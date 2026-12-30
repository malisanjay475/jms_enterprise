window.JPSMS = window.JPSMS || {};
const BRAND_NAME = 'JMS OCEAN';

function escHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
}

(function ensureBrandAssets() {
    if (typeof document === 'undefined') return;

    const setLink = (rel, href, type) => {
        let link = document.head.querySelector(`link[rel="${rel}"]`);
        if (!link) {
            link = document.createElement('link');
            link.rel = rel;
            document.head.appendChild(link);
        }
        link.href = href;
        if (type) link.type = type;
    };

    setLink('icon', '/favicon.ico', 'image/x-icon');
    setLink('apple-touch-icon', '/apple-touch-icon.png', 'image/png');
})();

(function (exports) {
    const API_BASE = '/api';
    const APP_ACCESS_CONFIG = [
        { id: 'dashboard', label: 'Dashboard', href: 'index.html' },
        { id: 'planning', label: 'Planning Board', href: 'planning.html' },
        { id: 'npd', label: 'NPD', href: 'npd.html' },
        { id: 'analyze', label: 'Analyze', href: 'analyze.html' },
        { id: 'raw_material', label: 'Raw Material', href: 'raw_material_jobwise.html' },
        { id: 'dpr', label: 'DPR', href: 'dpr.html?view=summary' },
        { id: 'purchase', label: 'Purchase', href: 'purchase_orders.html' },
        { id: 'billing_barcode', label: 'Billing Barcode', href: 'billing_barcode.html' },
        { id: 'masters', label: 'Masters', href: 'masters.html' },
        { id: 'management', label: 'Management', href: 'management.html' },
        { id: 'maintenance', label: 'Maintenance', href: 'maintenance.html?type=machine' },
        { id: 'quality', label: 'Quality', href: 'Quality.html' },
        { id: 'hr', label: 'HR', href: 'hr.html' },
        { id: 'shifting_module', label: 'Shifting Module', href: 'shifting_reports.html' },
        { id: 'wip_internal', label: 'WIP Internal', href: 'wip.html' },
        { id: 'reports', label: 'Reports', href: 'reports.html' },
        { id: 'users', label: 'User Management', href: 'users.html' },
        { id: 'notifications', label: 'Notifications', href: 'notifications.html' },
        { id: 'settings', label: 'Settings', href: 'settings.html' },
        { id: 'joy_learning', label: 'Joy Learning', href: 'joy.html' },
        { id: 'grinding', label: 'Grinding', href: 'grinding.html' },
        { id: 'packing', label: 'Packing', href: 'assembly.html' },
        { id: 'supervisor_app', label: 'Moulding Supervisor App', href: 'supervisor.html' },
        { id: 'qc_supervisor_app', label: 'QC Supervisor App', href: 'QCSupervisor.html' },
        { id: 'shifting_supervisor_app', label: 'Shifting Supervisor App', href: 'shifting_supervisor.html' },
        { id: 'wip_supervisor_app', label: 'WIP Supervisor App', href: 'wip_supervisor.html' }
    ];

    const PATH_APP_MAP = {
        '': 'dashboard',
        '/': 'dashboard',
        'index.html': 'dashboard',
        'planning.html': 'planning',
        'order_tracker.html': 'planning',
        'plan_transfers.html': 'planning',
        'npd.html': 'npd',
        'analyze.html': 'analyze',
        'raw_material_jobwise.html': 'raw_material',
        'dpr.html': 'dpr',
        'dpr_daily_report.html': 'dpr',
        'dpr_daily_report_detail.html': 'dpr',
        'one_page_report.html': 'dpr',
        'std_label_print.html': 'dpr',
        'job_summary.html': 'dpr',
        'job_active_requests.html': 'dpr',
        // Pulse sits under the Analyze menu, so Analyze access governs it. The
        // nav hides a sub-item whose href the user cannot open, so this has to
        // match the menu it lives in or the link would show and then deny.
        'pulse.html': 'analyze',
        'purchase_orders.html': 'purchase',
        'purchase_vendors.html': 'purchase',
        'purchase_grn.html': 'purchase',
        'billing_barcode.html': 'billing_barcode',
        'billing_barcode_master.html': 'billing_barcode',
        'masters.html': 'masters',
        'management.html': 'management',
        'maintenance.html': 'maintenance',
        'quality.html': 'quality',
        'qc_memo.html': 'quality',
        'fpa.html': 'quality',
        'qc_setup_report.html': 'quality',
        'hr.html': 'hr',
        'hr_performance.html': 'hr', 'hr_attendance.html': 'hr', 'hr_payroll.html': 'hr', 'hr_exit.html': 'hr', 'hr_recruit.html': 'hr', 'hr_punch.html': 'hr', 'hr_contract.html': 'hr', 'hr_expenses.html': 'hr',
        'hr_interview_panel.html': 'hr',
        'shifting_reports.html': 'shifting_module',
        'shifting_logs.html': 'shifting_module',
        'shifting_summary.html': 'shifting_module',
        'shifting_shift_report.html': 'shifting_module',
        'shifting_manual_entry.html': 'shifting_module',
        'shifting.html': 'shifting_module',
        'wip.html': 'wip_internal',
        'reports.html': 'reports',
        'users.html': 'users', 'chat_users.html': 'users',
        'notifications.html': 'notifications',
        'settings.html': 'settings',
        'packing_settings.html': 'settings',
        'packing_masters.html': 'packing',
        'joy.html': 'joy_learning',
        'grinding.html': 'grinding',
        'assembly.html': 'packing',
        'scanning.html': 'packing',
        'scan_station.html': 'packing',
        'packing_reports.html': 'packing',
        'packing_handover.html': 'packing',
        'packing_stock.html': 'packing',
        'packing_live.html': 'packing',
        'packing_dispatch.html': 'packing',
        'scanning_list.html': 'packing',
        'scanning_dashboard.html': 'packing',
        'scanner_devices.html': 'packing',
        'barcode_printer.html': 'packing',
        'supervisor.html': 'supervisor_app',
        'qcsupervisor.html': 'qc_supervisor_app',
        'shifting_supervisor.html': 'shifting_supervisor_app',
        'wip_supervisor.html': 'wip_supervisor_app'
    };

    const ROLE_APP_DEFAULTS = {
        supervisor: 'supervisor.html',
        qc_supervisor: 'QCSupervisor.html',
        shifting_supervisor: 'shifting_supervisor.html',
        quality: 'Quality.html',
        planning: 'planning.html',
        planner: 'planning.html'
    };

    function readStoredJson(key, fallback = null) {
        try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (_err) {
            return fallback;
        }
    }

    function getStoredFactories() {
        return readStoredJson('jpsms_allowed_factories', []);
    }

    function userCanSelectAllFactories(user = readStoredJson('user', {})) {
        return localStorage.getItem('jpsms_can_all_factories') === 'true'
            || user?.can_select_all_factories === true
            || String(user?.role_code || '').toLowerCase() === 'superadmin'
            || String(user?.username || '').toLowerCase() === 'superadmin';
    }

    function isAdminLikeUser(user = readStoredJson('user', {})) {
        const role = String(user?.role_code || '').toLowerCase();
        return role === 'admin' || role === 'superadmin';
    }

    function isSuperadminUser(user = readStoredJson('user', {})) {
        // Match backend requireErpSuperadmin: role_code OR username === 'superadmin'.
        // The seed superadmin account has role_code 'admin' but username 'superadmin'.
        return String(user?.role_code || '').toLowerCase() === 'superadmin'
            || String(user?.username || '').toLowerCase() === 'superadmin';
    }

    function formatSidebarLabel(value) {
        return String(value || '')
            .replace(/[_-]+/g, ' ')
            .replace(/\b\w/g, ch => ch.toUpperCase())
            .trim() || 'Operator';
    }

    function getPermissionActionCandidates(action) {
        const normalizedAction = String(action || 'view').toLowerCase();
        if (normalizedAction === 'add' || normalizedAction === 'delete') {
            return [normalizedAction, 'other', 'edit'];
        }
        if (normalizedAction === 'other') {
            return ['other', 'add', 'delete', 'edit'];
        }
        return [normalizedAction];
    }

    function normalizePermissionsObject(permissions = {}) {
        if (!permissions || typeof permissions !== 'object') return {};
        const normalized = {};

        Object.entries(permissions).forEach(([feature, config]) => {
            if (feature === '__apps' || feature === 'app_access') {
                normalized[feature] = (config && typeof config === 'object' && !Array.isArray(config)) ? { ...config } : {};
                return;
            }
            if (!config || typeof config !== 'object' || Array.isArray(config)) {
                normalized[feature] = config;
                return;
            }

            const nextConfig = {};
            ['view', 'add', 'edit', 'print', 'delete'].forEach(action => {
                const candidates = getPermissionActionCandidates(action);
                for (const candidate of candidates) {
                    if (config[candidate] !== undefined) {
                        nextConfig[action] = config[candidate] === true;
                        break;
                    }
                }
            });

            normalized[feature] = nextConfig;
        });

        return normalized;
    }

    function normalizeAppPath(pathname = '') {
        const raw = String(pathname || '').trim().toLowerCase();
        if (!raw || raw === '/') return 'index.html';
        const withoutHash = raw.split('#')[0];
        const withoutQuery = withoutHash.split('?')[0];
        const stripped = withoutQuery.replace(/^\//, '');
        return stripped || 'index.html';
    }

    function getExplicitAppAccessMap(user = readStoredJson('user', {})) {
        const normalizedPermissions = normalizePermissionsObject(user?.permissions || {});
        const appMap = normalizedPermissions.__apps || normalizedPermissions.app_access || {};
        const keys = Object.keys(appMap || {});
        if (!keys.length) return null;
        const normalized = {};
        keys.forEach((key) => {
            normalized[String(key)] = appMap[key] === true;
        });
        return normalized;
    }

    function resolveAppIdFromPath(pathname = window.location.pathname) {
        const normalizedPath = normalizeAppPath(pathname);
        return PATH_APP_MAP[normalizedPath] || null;
    }

    function canAccessAppId(appId, user = readStoredJson('user', {})) {
        if (!appId) return true;
        if (isAdminLikeUser(user)) return true;
        const appMap = getExplicitAppAccessMap(user);
        if (!appMap) {
            // No app ticks of their own: use their role template's, if it has any.
            const access = readAccess(user);
            if (access && access.role_apps && typeof access.role_apps === 'object') return access.role_apps[appId] === true;
            return true;
        }
        return appMap[appId] === true;
    }

    // ---- Access Center (User Management) ----
    // /api/access/me answers, per logged-in user: special rights, page ticks (own tick,
    // else role template) and the role template's app ticks. Kept in localStorage and
    // refreshed on every page load.
    const ACCESS_STORE_KEY = 'jms_access';

    function readAccess(user = readStoredJson('user', {})) {
        const a = readStoredJson(ACCESS_STORE_KEY, null);
        if (!a || !user || !user.username) return null;
        if (String(a.username || '').toLowerCase() !== String(user.username).toLowerCase()) return null;
        return a;
    }

    async function loadAccess() {
        try {
            const u = readStoredJson('user', {});
            if (!u || !u.username) return null;
            const r = await fetch('/api/access/me', { credentials: 'same-origin', headers: { 'X-User-Name': u.username } });
            if (!r.ok) return null;
            const j = await r.json();
            if (!j || !j.ok) return null;
            const a = {
                username: j.username, role: j.role, superadmin: !!j.superadmin, main: j.main === true,
                rights: j.rights || {}, pages: j.pages || {}, role_apps: j.role_apps || null, at: Date.now()
            };
            localStorage.setItem(ACCESS_STORE_KEY, JSON.stringify(a));
            return a;
        } catch (_err) {
            return null;
        }
    }

    /** true / false when this page has a tick for the user (own or role), else undefined. */
    function pageTick(pathname, user = readStoredJson('user', {})) {
        if (isSuperadminUser(user)) return true;
        const a = readAccess(user);
        if (!a || !a.pages) return undefined;
        const v = a.pages[normalizeAppPath(pathname)];
        return typeof v === 'boolean' ? v : undefined;
    }

    /** Smart Ops opens from the main server only, for people with the "Open Smart Ops" right. */
    function canOpenSmartops() {
        const a = readAccess();
        return !!a && a.main === true && hasRightClient('smartops.open');
    }

    /** May the logged-in user do this special right? fallback (bool or fn(user)) is used
     *  only until /api/access/me has answered once. */
    function hasRightClient(key, fallback = false) {
        const u = readStoredJson('user', {});
        if (isSuperadminUser(u)) return true;
        const a = readAccess(u);
        if (a && a.rights && typeof a.rights[key] === 'boolean') return a.rights[key];
        if (typeof fallback === 'function') {
            try { return !!fallback(u); } catch (_err) { return false; }
        }
        return !!fallback;
    }

    function isChatOnlyUser(user = readStoredJson('user', {})) {
        if (!user || isAdminLikeUser(user)) return false;
        if (String(user.role_code || '').toLowerCase() === 'chat_user') return true;
        const appMap = getExplicitAppAccessMap(user);
        return !!appMap && !Object.keys(appMap).some((k) => appMap[k] === true);
    }

    function getAllowedAppsForUser(user = readStoredJson('user', {})) {
        return APP_ACCESS_CONFIG.filter(app => canAccessAppId(app.id, user));
    }

    function getDefaultLandingHref(user = readStoredJson('user', {}), preferredHref = '') {
        if (isChatOnlyUser(user)) return 'chat_app.html';
        const preferredAppId = preferredHref ? resolveAppIdFromPath(preferredHref) : null;
        if (preferredHref && canAccessAppId(preferredAppId, user)) {
            return preferredHref;
        }

        const role = String(user?.role_code || '').toLowerCase();
        const roleHref = ROLE_APP_DEFAULTS[role];
        if (roleHref) {
            const roleAppId = resolveAppIdFromPath(roleHref);
            if (canAccessAppId(roleAppId, user)) return roleHref;
        }

        const firstAllowed = getAllowedAppsForUser(user)[0];
        return firstAllowed?.href || 'index.html';
    }

    function getLogoutRedirectForCurrentPath() {
        const currentPath = normalizeAppPath(window.location.pathname);
        const portalPaths = new Set([
            'supervisor.html',
            'qcsupervisor.html',
            'shifting_supervisor.html',
            'wip_supervisor.html'
        ]);
        return portalPaths.has(currentPath) ? `/${currentPath}` : '/login.html';
    }

    function getCurrentFactoryScope() {
        const id = localStorage.getItem('jpsms_factory_id');
        const name = localStorage.getItem('jpsms_factory_name');
        return {
            id,
            name: name || (id === 'all' ? 'All Factories' : ''),
            isAll: id === 'all'
        };
    }

    function setCurrentFactoryScope(factoryId, factoryName) {
        if (factoryId === null || factoryId === undefined || factoryId === '') {
            localStorage.removeItem('jpsms_factory_id');
        } else {
            localStorage.setItem('jpsms_factory_id', String(factoryId));
        }

        if (factoryName) {
            localStorage.setItem('jpsms_factory_name', factoryName);
        } else {
            localStorage.removeItem('jpsms_factory_name');
        }
    }

    function getWriteFactoryScope() {
        const id = localStorage.getItem('jpsms_write_factory_id');
        const name = localStorage.getItem('jpsms_write_factory_name');
        return {
            id,
            name: name || (id === 'all' ? 'All Factories' : ''),
            isAll: id === 'all'
        };
    }

    function setWriteFactoryScope(factoryId, factoryName) {
        if (factoryId === null || factoryId === undefined || factoryId === '') {
            localStorage.removeItem('jpsms_write_factory_id');
        } else {
            localStorage.setItem('jpsms_write_factory_id', String(factoryId));
        }

        if (factoryName) {
            localStorage.setItem('jpsms_write_factory_name', factoryName);
        } else {
            localStorage.removeItem('jpsms_write_factory_name');
        }
    }

    // --- API ---
    async function request(endpoint, options = {}) {
        if (!options.skipLoader) toggleLoader(true);
        const token = localStorage.getItem('token');
        const headers = { 'Content-Type': 'application/json', ...options.headers };
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const currentUser = readStoredJson('user', {});
        if (currentUser?.username) headers['X-User-Name'] = currentUser.username;

        // Inject Factory Context
        const factoryId = localStorage.getItem('jpsms_factory_id');
        // A caller may scope one request to another unit (e.g. the DPR Compliance Factory
        // dropdown); the server still checks it against the user's factory access.
        if (factoryId && !headers['X-Factory-ID']) headers['X-Factory-ID'] = factoryId;
        const writeFactoryId = localStorage.getItem('jpsms_write_factory_id');
        if (writeFactoryId) headers['X-Write-Factory-ID'] = writeFactoryId;

        if (options.body instanceof FormData) {
            delete headers['Content-Type']; // Let browser set boundary
        }

        // Add 10s Timeout to ALL requests (Prevents "Unlimited Loading")
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 600000);

        try {
            const res = await fetch(API_BASE + endpoint, {
                ...options,
                headers,
                signal: controller.signal
            });
            clearTimeout(timeoutId);
            const data = await res.json();
            // No valid login session (session expired, or login is required everywhere
            // — sessionPolicy.js): go to the login page once instead of failing quietly.
            if (res.status === 401 && data && data.code === 'AUTH_REQUIRED'
                && !/login\.html$/i.test(window.location.pathname || '')) {
                try { sessionStorage.setItem('jms_login_reason', 'session'); } catch (_e) { }
                try { localStorage.removeItem('jpsms_user'); } catch (_e) { }
                exports.auth.logout();
            }
            // Role must use two-factor login and this user hasn't set it up yet: the
            // login session only opens the 2FA setup page.
            if (res.status === 403 && data && data.code === 'TWOFA_ENROLL_REQUIRED'
                && !/(login|twofa)\.html$/i.test(window.location.pathname || '')) {
                window.location.href = '/twofa.html';
            }
            if (!res.ok) throw new Error(data.error || 'Request failed');
            return data;
        } catch (err) {
            clearTimeout(timeoutId);
            console.error('API Error:', err);
            // Ignore abort errors (usually manual navigation or timeout)
            // silentError: the page shows the error itself (e.g. a refused scan).
            if (err.name !== 'AbortError' && !options.silentError) {
                toast(err.message === 'The user aborted a request.' ? 'Request Timed Out' : err.message, 'error');
            }
            throw err;
        } finally {
            if (!options.skipLoader) toggleLoader(false);
        }
    }

    exports.api = {
        get: (url) => request(url),
        post: (url, body) => request(url, { method: 'POST', body: JSON.stringify(body) }),
        put: (url, body) => request(url, { method: 'PUT', body: JSON.stringify(body) }),
        patch: (url, body, opts = {}) => request(url, { method: 'PATCH', body: JSON.stringify(body), ...opts }),
        delete: (url) => request(url, { method: 'DELETE' }),
        upload: (url, formData) => request(url, { method: 'POST', body: formData }),
        request: (url, options) => request(url, options) // Expose generic just in case
    };

    exports.factories = {
        getAllowed: () => getStoredFactories(),
        canSelectAll: (user) => userCanSelectAllFactories(user),
        getCurrentScope: () => getCurrentFactoryScope(),
        setCurrentScope: (factoryId, factoryName) => setCurrentFactoryScope(factoryId, factoryName),
        getWriteScope: () => getWriteFactoryScope(),
        setWriteScope: (factoryId, factoryName) => setWriteFactoryScope(factoryId, factoryName),
        // More than one unit to choose from (several allowed factories, or "All" rights).
        canSwitch: (user = readStoredJson('user', {})) => userCanSwitchFactory(user),
        // Switch the working unit in place (read + write scope) and reload the page.
        // The server re-checks every X-Factory-ID against the user's factory access.
        // A page that can refresh itself for the new unit sets window.jmsFactorySwitchHandler
        // (returns true when it handled the switch) so there is no full page reload.
        switchTo: (factoryId, factoryName) => {
            setCurrentFactoryScope(factoryId, factoryName);
            setWriteFactoryScope(factoryId, factoryName);
            if (typeof window.jmsFactorySwitchHandler === 'function') {
                let handled = false;
                try { handled = window.jmsFactorySwitchHandler(String(factoryId), factoryName) === true; } catch (e) { console.warn('Factory switch handler failed:', e); }
                if (handled) {
                    document.getElementById('jms-factory-switcher')?.remove();
                    return;
                }
            }
            window.location.reload();
        },
        openSwitcher: () => openFactorySwitcher()
    };

    function userCanSwitchFactory(user) {
        return isAdminLikeUser(user) || userCanSelectAllFactories(user) || getStoredFactories().length > 1;
    }

    async function openFactorySwitcher() {
        const user = readStoredJson('user', {});
        let factories = getStoredFactories();
        let canAll = userCanSelectAllFactories(user) || isAdminLikeUser(user);
        try {
            const res = await request('/factories', { skipLoader: true });
            if (res && res.ok && Array.isArray(res.data)) {
                factories = res.data;
                localStorage.setItem('jpsms_allowed_factories', JSON.stringify(factories));
                if (res.can_select_all_factories === true) {
                    canAll = true;
                    localStorage.setItem('jpsms_can_all_factories', 'true');
                }
            }
        } catch (_e) { /* fall back to the list stored at login */ }

        const current = String(getCurrentFactoryScope().id || '');
        const options = [];
        if (canAll && factories.length > 1) options.push({ id: 'all', name: 'All Factories', sub: 'Combined view across every allowed factory' });
        factories.forEach(fc => options.push({ id: String(fc.id), name: fc.name, sub: [fc.code, fc.location].filter(Boolean).join(' - ') }));
        if (!options.length) { toast('No factory access assigned to this login.', 'error'); return; }

        document.getElementById('jms-factory-switcher')?.remove();
        const overlay = document.createElement('div');
        overlay.id = 'jms-factory-switcher';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,0.45);z-index:10050;display:flex;align-items:center;justify-content:center;padding:16px';
        overlay.innerHTML = `
            <div style="background:#fff;border-radius:10px;width:100%;max-width:420px;max-height:80vh;overflow:auto;box-shadow:0 20px 50px rgba(0,0,0,0.25)">
              <div style="display:flex;justify-content:space-between;align-items:center;padding:14px 16px;border-bottom:1px solid #e2e8f0">
                <strong style="font-size:1rem;color:#0f172a">Switch Factory</strong>
                <button type="button" data-close style="border:none;background:transparent;font-size:1.3rem;cursor:pointer;color:#64748b">&times;</button>
              </div>
              <div style="padding:8px">
                ${options.map(o => `
                  <button type="button" data-fid="${escHtml(o.id)}" data-fname="${escHtml(o.name)}" style="display:block;width:100%;text-align:left;padding:10px 12px;margin:4px 0;border:1px solid ${o.id === current ? '#2563eb' : '#e2e8f0'};background:${o.id === current ? '#eff6ff' : '#fff'};border-radius:8px;cursor:pointer">
                    <div style="font-weight:600;color:#0f172a">${escHtml(o.name)}${o.id === current ? ' <span style="color:#2563eb;font-size:0.75rem">(current)</span>' : ''}</div>
                    ${o.sub ? `<div style="font-size:0.78rem;color:#64748b">${escHtml(o.sub)}</div>` : ''}
                  </button>`).join('')}
              </div>
            </div>`;
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay || e.target.closest('[data-close]')) { overlay.remove(); return; }
            const btn = e.target.closest('[data-fid]');
            if (!btn) return;
            if (btn.dataset.fid === current) { overlay.remove(); return; }
            exports.factories.switchTo(btn.dataset.fid, btn.dataset.fname);
        });
        document.body.appendChild(overlay);
    }

    // Best-effort GPS fix for MAIN-server geofenced login. Resolves { lat, lng, acc }
    // or null (denied / unsupported / timeout). The server decides whether it's required —
    // non-global users on MAIN are blocked without a valid in-range fix.
    function getLoginGeo(timeoutMs = 9000) {
        return new Promise((resolve) => {
            // Only the MAIN (internet) server enforces the geofence, and it is always
            // served over HTTPS (a secure context). LOCAL factory servers run on plain
            // HTTP (insecure context) where geolocation is unavailable anyway — skip
            // immediately so LOCAL login keeps its exact prior behaviour with no
            // permission prompt and no delay.
            if (typeof window !== 'undefined' && window.isSecureContext === false) return resolve(null);
            if (!('geolocation' in navigator)) return resolve(null);
            let done = false;
            const finish = (v) => { if (!done) { done = true; resolve(v); } };
            try {
                navigator.geolocation.getCurrentPosition(
                    (p) => finish({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
                    () => finish(null),
                    { enableHighAccuracy: true, maximumAge: 0, timeout: timeoutMs }
                );
            } catch { finish(null); }
            setTimeout(() => finish(null), timeoutMs + 500);
        });
    }

    // Saves a successful login answer (POST /api/login or /api/login/2fa).
    async function storeLogin(res) {
        if (!res || !res.ok) throw new Error((res && res.error) || 'Login failed');
        localStorage.setItem('token', 'dummy-token-for-now'); // Simulating token
        localStorage.setItem('user', JSON.stringify(res.data));
        localStorage.setItem('jpsms_login_at', String(Date.now()));
        localStorage.setItem('jpsms_allowed_factories', JSON.stringify(res.factories || []));
        localStorage.setItem('jpsms_can_all_factories', res.can_select_all_factories ? 'true' : 'false');
        localStorage.removeItem(ACCESS_STORE_KEY);
        await loadAccess();
        return {
            user: res.data,
            factories: res.factories || [],
            twofaEnrollRequired: res.twofa_enroll_required === true
        };
    }

    // --- Auth ---
    exports.auth = {
        getLoginGeo,
        login: async (username, password, options = {}) => {
            const payload = { username, password };
            if (options?.requested_app) payload.requested_app = options.requested_app;
            const geo = (options && options.geo) ? options.geo : await getLoginGeo();
            const latOk = geo && Number.isFinite(geo.lat) && geo.lat >= -90 && geo.lat <= 90;
            const lngOk = geo && Number.isFinite(geo.lng) && geo.lng >= -180 && geo.lng <= 180;
            if (latOk && lngOk) {
                payload.geo_lat = geo.lat;
                payload.geo_lng = geo.lng;
                // Only forward a sane accuracy; the server treats a missing one as no margin.
                if (Number.isFinite(geo.acc) && geo.acc >= 0) payload.geo_acc = geo.acc;
            }
            const res = await exports.api.post('/login', payload);
            // Two-factor login: the password was right, now the authenticator code is
            // needed (POST /api/login/2fa via verifyTwoFactor). No session yet.
            if (res && res.twofa_required) return { twofaRequired: true, message: res.error || '' };
            return storeLogin(res);
        },
        // Second login step: a 6-digit authenticator code or a one-time recovery code.
        // The server remembers the first step in a 5-minute HttpOnly cookie.
        verifyTwoFactor: async (code) => {
            const res = await exports.api.post('/login/2fa', { code: String(code || '').trim() });
            if (res && !res.ok && res.twofa_expired) {
                const err = new Error(res.error || 'Please enter your password again.');
                err.twofaExpired = true;
                throw err;
            }
            return storeLogin(res);
        },
        logout: () => {
            // End the server session too (its HttpOnly cookie can't be cleared from JS).
            // keepalive lets the request finish while the page navigates away.
            try { fetch('/api/logout', { method: 'POST', credentials: 'same-origin', keepalive: true }).catch(() => {}); } catch (_) { }
            // Reset loader state on logout
            loaderCount = 0;
            toggleLoader(false);
            localStorage.removeItem('token');
            localStorage.removeItem('user');
            localStorage.removeItem(ACCESS_STORE_KEY);
            localStorage.removeItem('jpsms_login_at');
            localStorage.removeItem('jpsms_allowed_factories');
            localStorage.removeItem('jpsms_can_all_factories');
            localStorage.removeItem('jpsms_factory_id');
            localStorage.removeItem('jpsms_factory_name');
            localStorage.removeItem('jpsms_write_factory_id');
            localStorage.removeItem('jpsms_write_factory_name');
            window.location.href = getLogoutRedirectForCurrentPath();
        },
        // Show a modal listing the PCs/devices where this user is currently active,
        // with an option to log out from all other devices.
        showMyDevices: async () => {
            const user = JSON.parse(localStorage.getItem('user') || '{}');
            if (!user.username) return;

            let m = document.getElementById('jms-devices-modal');
            if (!m) {
                m = document.createElement('div');
                m.id = 'jms-devices-modal';
                m.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:99999;display:flex;align-items:center;justify-content:center;';
                m.innerHTML = `
                    <div style="background:#fff;padding:22px;border-radius:12px;box-shadow:0 10px 25px rgba(0,0,0,0.2);width:min(460px,92vw);max-height:80vh;overflow:auto;">
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
                            <h3 style="margin:0;font-size:1.1rem;">Logged-in Devices</h3>
                            <button id="jms-devices-close" style="border:none;background:transparent;font-size:1.4rem;cursor:pointer;line-height:1;">&times;</button>
                        </div>
                        <div id="jms-devices-list" style="color:#555;font-size:0.9rem;">Loading…</div>
                        <div style="margin-top:18px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                            <a href="/twofa.html" style="font-size:0.9rem;color:#024c81;text-decoration:none;"><i class="bi bi-shield-lock"></i> Two-factor login</a>
                            <button id="jms-logout-others" class="btn" style="padding:9px 16px;background:#dc2626;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:0.9rem;">Log out from all other devices</button>
                        </div>
                    </div>`;
                document.body.appendChild(m);
                m.querySelector('#jms-devices-close').addEventListener('click', () => { m.style.display = 'none'; });
                m.addEventListener('click', (e) => { if (e.target === m) m.style.display = 'none'; });
                m.querySelector('#jms-logout-others').addEventListener('click', async () => {
                    if (!confirm('Log out from all OTHER devices? This device will stay logged in.')) return;
                    try {
                        const res = await exports.api.post('/logout-all', { username: user.username });
                        if (res.ok) {
                            if (res.keep_login_at) localStorage.setItem('jpsms_login_at', String(res.keep_login_at));
                            toast('Other devices will be logged out within a minute.', 'success');
                            m.style.display = 'none';
                        } else {
                            toast(res.error || 'Failed', 'error');
                        }
                    } catch (e) {
                        toast('Failed to log out other devices', 'error');
                    }
                });
            }
            m.style.display = 'flex';

            const listEl = m.querySelector('#jms-devices-list');
            listEl.textContent = 'Loading…';
            try {
                const sid = window._jmsSessionId || '';
                const res = await exports.api.get(`/my-sessions?username=${encodeURIComponent(user.username)}&session_id=${encodeURIComponent(sid)}`);
                const sessions = (res && res.sessions) || [];
                if (!sessions.length) { listEl.textContent = 'No active devices found.'; return; }
                listEl.innerHTML = sessions.map(s => {
                    const seen = new Date(s.last_seen);
                    const mins = Math.max(0, Math.round((Date.now() - seen.getTime()) / 60000));
                    const seenTxt = mins <= 0 ? 'just now' : `${mins} min ago`;
                    const badge = s.is_current ? ' <span style="color:#16a34a;font-weight:600;">(this device)</span>' : '';
                    return `<div style="padding:10px 0;border-bottom:1px solid #eee;">
                        <div style="font-weight:600;color:#222;">${escHtml(s.description)}${badge}</div>
                        <div style="font-size:0.8rem;color:#777;">${escHtml(s.device_type || '')} · IP ${escHtml(s.ip_address || 'unknown')} · ${escHtml(s.app_id || '')} · seen ${seenTxt}</div>
                    </div>`;
                }).join('');
            } catch (e) {
                listEl.textContent = 'Failed to load devices.';
            }
        },
        getUser: () => JSON.parse(localStorage.getItem('user') || '{}'),
        getAppAccessMap: (user = readStoredJson('user', {})) => getExplicitAppAccessMap(user),
        getAppConfig: () => APP_ACCESS_CONFIG.slice(),
        resolveAppIdFromPath: (pathname) => resolveAppIdFromPath(pathname),
        canAccessApp: (appIdOrPath, user = readStoredJson('user', {})) => {
            const isPath = String(appIdOrPath || '').includes('.html') || String(appIdOrPath || '').includes('/');
            if (isPath) {
                const tick = pageTick(appIdOrPath, user);
                if (tick !== undefined) return tick;
            }
            const resolvedAppId = String(appIdOrPath || '').includes('.html') || String(appIdOrPath || '').includes('/')
                ? resolveAppIdFromPath(appIdOrPath)
                : String(appIdOrPath || '').trim();
            return canAccessAppId(resolvedAppId, user);
        },
        getDefaultLandingHref: (user = readStoredJson('user', {}), preferredHref = '') => getDefaultLandingHref(user, preferredHref),
        requireAuth: () => {
            const u = JSON.parse(localStorage.getItem('user') || '{}');
            if (!u.username) {
                window.location.href = getLogoutRedirectForCurrentPath();
                throw new Error('Unauthorized');
            }
            // Refresh this user's rights / page ticks in the background.
            loadAccess();
            const path = window.location.pathname.toLowerCase();
            // A page ticked for this person (or their role) in User Management opens even if
            // their role or app ticks would block it; an unticked page never opens.
            const thisPageTick = pageTick(path, u);
            if (thisPageTick === false && !isAdminLikeUser(u)) {
                toast('You do not have access to this page.', 'error');
                window.location.href = '/' + getDefaultLandingHref(u);
                throw new Error('Page access denied');
            }
            const pageGranted = thisPageTick === true;
            // Strict lockout for Mobile-only roles if they try to access Desktop Shell pages
            if (!pageGranted && u.role_code === 'qc_supervisor' && !path.includes('qcsupervisor.html')) {
                window.location.href = '/QCSupervisor.html';
                throw new Error('Redirecting to Mobile Portal');
            }
            if (!pageGranted && u.role_code === 'supervisor' && !path.includes('supervisor.html')) {
                window.location.href = '/supervisor.html';
                throw new Error('Redirecting to Supervisor Portal');
            }
            if (!pageGranted && u.role_code === 'shifting_supervisor' && !path.includes('shifting_supervisor.html')) {
                window.location.href = '/shifting_supervisor.html';
                throw new Error('Redirecting to Shifting Portal');
            }
            // Chat-only people (signed up from JMS Chat, or given no app at all) get the chat
            // app instead of an empty JMS home page.
            if (!pageGranted && isChatOnlyUser(u) && !path.includes('chat_app.html')) {
                window.location.replace('/chat_app.html');
                throw new Error('Redirecting to JMS Chat');
            }
            const currentAppId = resolveAppIdFromPath(path);
            if (!pageGranted && currentAppId && !canAccessAppId(currentAppId, u)) {
                toast('You do not have access to this app.', 'error');
                window.location.href = '/' + getDefaultLandingHref(u);
                throw new Error('App access denied');
            }
            const currentScope = getCurrentFactoryScope();
            const writeScope = getWriteFactoryScope();
            if (!writeScope.id && currentScope.id) {
                setWriteFactoryScope(currentScope.id, currentScope.name);
            }
            return u;
        },
        can: (feature, action = 'view') => {
            const u = JSON.parse(localStorage.getItem('user') || '{}');
            if (isAdminLikeUser(u)) return true; // Admin/Superadmin have full access

            // 1. Granular Check
            const p = u.permissions || {};
            const actionCandidates = getPermissionActionCandidates(action);
            // permission keys: "planning_edit", "masters_edit", "ai_access"
            for (const actionKey of actionCandidates) {
                const flatKey = `${feature}_${actionKey}`;
                if (p[flatKey] !== undefined) return p[flatKey] === true;
            }

            // If feature key exists
            if (p[feature] !== undefined) {
                // Handle Nested Objects (e.g. planning: { view: true })
                if (typeof p[feature] === 'object' && p[feature] !== null) {
                    for (const actionKey of actionCandidates) {
                        if (p[feature][actionKey] !== undefined) {
                            return p[feature][actionKey] === true;
                        }
                    }
                    return false;
                }
                // Handle Simple Flags (e.g. ai_access: true)
                return p[feature] === true;
            }

            // 2. Role Fallback (Legacy)
            if (feature === 'masters' && action === 'edit') return ['supervisor', 'manager', 'planner'].includes(u.role_code);
            if (feature === 'planning' && action === 'edit') return ['supervisor', 'manager', 'planner'].includes(u.role_code);
            if (feature === 'planning' && action === 'view') return true; // Explicitly allow view for everyone authenticated
            return true;
        },
        hasRight: (key, fallback) => hasRightClient(key, fallback),
        canOpenSmartops: () => canOpenSmartops(),
        loadAccess: () => loadAccess(),
        getAccess: () => readAccess(),
        hasRole: (role) => {
            const u = JSON.parse(localStorage.getItem('user') || '{}');
            if (String(role || '').toLowerCase() === 'admin') return isAdminLikeUser(u);
            return u.role_code === role;
        },
        normalizePermissions: (permissions = {}) => normalizePermissionsObject(permissions),
        isAdminLike: (user = readStoredJson('user', {})) => isAdminLikeUser(user),
        isSuperadmin: (user = readStoredJson('user', {})) => isSuperadminUser(user),
        // Auto-Logout Timer
        initAutoLogout: () => {
            let warningTimer;
            let logoutTimer;
            let countdownInterval;

            // 59 Minutes Warning, 60 Minutes Logout (idle-based)
            const WARNING_TIME = 59 * 60 * 1000;
            const LOGOUT_TIME = 60 * 60 * 1000;

            // Function Hoisting Solution: Define resetTimers first
            const resetTimers = () => {
                // Only if logged in
                if (!localStorage.getItem('token')) return;

                console.log('[Auto-Logout] Activity detected. Resetting timers.');

                clearTimeout(warningTimer);
                clearTimeout(logoutTimer);
                clearInterval(countdownInterval);

                hideWarning();

                // Set new timers
                warningTimer = setTimeout(showWarning, WARNING_TIME);
                logoutTimer = setTimeout(() => {
                    console.warn('[Auto-Logout] Timeout reached. Logging out.');
                    exports.auth.logout();
                }, LOGOUT_TIME);
            };

            const hideWarning = () => {
                const m = document.getElementById('session-warning-modal');
                if (m) {
                    m.style.display = 'none';
                    const btn = m.querySelector('#stay-logged-in-btn');
                    if (btn) btn.textContent = 'Stay Logged In';
                }
            };

            const showWarning = () => {
                const m = getModal();
                m.style.display = 'flex';

                // Live Countdown
                let left = 60;
                const span = m.querySelector('#session-countdown');

                clearInterval(countdownInterval);
                countdownInterval = setInterval(() => {
                    left--;
                    if (span) span.textContent = left;
                    if (left <= 0) clearInterval(countdownInterval);
                }, 1000);
            };

            // Create Modal if not exists
            const getModal = () => {
                let m = document.getElementById('session-warning-modal');
                if (!m) {
                    m = document.createElement('div');
                    m.id = 'session-warning-modal';
                    m.style.position = 'fixed';
                    m.style.top = '0'; m.style.left = '0';
                    m.style.width = '100vw'; m.style.height = '100vh';
                    m.style.background = 'rgba(0,0,0,0.5)';
                    m.style.zIndex = '99999';
                    m.style.display = 'none'; // Hidden by default
                    m.style.alignItems = 'center';
                    m.style.justifyContent = 'center';
                    m.innerHTML = `
                        <div style="background:white; padding:25px; border-radius:12px; box-shadow:0 10px 25px rgba(0,0,0,0.2); text-align:center; max-width:400px;">
                            <h3 style="margin-top:0; color:#dc2626;">Session Expiring</h3>
                            <p style="color:#555; margin:15px 0;">You have been inactive for a while. You will be logged out in <span id="session-countdown" style="font-weight:bold">60</span> seconds.</p>
                            <button id="stay-logged-in-btn" class="btn btn-primary" style="padding:10px 20px; font-size:1rem; cursor:pointer;">Stay Logged In</button>
                        </div>
                    `;
                    document.body.appendChild(m);

                    // Button click forces simple reset
                    const btn = m.querySelector('#stay-logged-in-btn');
                    btn.addEventListener('click', (e) => {
                        e.stopPropagation(); // Stop bubbling
                        console.log('[Auto-Logout] User clicked Stay Logged In');
                        btn.textContent = 'Resuming...';
                        resetTimers();
                    });
                }
                return m;
            };

            // Throttle Main Reset
            let lastReset = 0;
            const throttledReset = () => {
                const now = Date.now();
                if (now - lastReset > 5000) {
                    resetTimers();
                    lastReset = now;
                }
            };

            // Events
            ['load', 'mousemove', 'mousedown', 'click', 'scroll', 'keypress', 'touchstart'].forEach(evt => {
                window.addEventListener(evt, throttledReset, { passive: true });
            });

            // Start
            resetTimers();
        }

    };

    // v2 key: the old one could be set by a click while the menu was auto-collapsed.
    const SIDEBAR_COLLAPSED_KEY = 'sidebar_collapsed_v2';
    function isSidebarCollapsedSaved() {
        try { return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true'; } catch (_) { return false; }
    }

    function applyViewportLayoutMode() {
        if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) return;
        const width = window.innerWidth || document.documentElement.clientWidth || 0;
        const height = window.innerHeight || document.documentElement.clientHeight || 0;
        const mobile = isMobileShellViewport();
        const compact = width <= 1440;
        const tight = width <= 1280 || height <= 820;
        const short = height <= 760;
        const body = document.body;

        body.classList.toggle('viewport-compact', compact);
        body.classList.toggle('viewport-tight', tight);
        body.classList.toggle('viewport-short', short);
        body.classList.remove('sidebar-auto-collapsed');

        const sb = document.querySelector('.sidebar');
        if (sb) {
            // The menu stays open at every window size; only the user collapses it.
            sb.classList.remove('auto-collapsed');
            // The phone drawer always shows full names; the saved collapse is for the docked menu.
            const collapsed = !mobile && isSidebarCollapsedSaved();
            sb.classList.toggle('collapsed', collapsed);
            body.classList.toggle('sidebar-collapsed', collapsed);
            if (!mobile) {
                sb.classList.remove('mobile-open');
                body.classList.remove('mobile-sidebar-open');
            }
        }

        refreshMobileSidebarControls();
    }

    let viewportLayoutWatcherBound = false;
    function ensureViewportLayoutWatcher() {
        if (viewportLayoutWatcherBound || typeof window === 'undefined') {
            applyViewportLayoutMode();
            return;
        }
        viewportLayoutWatcherBound = true;

        let resizeTimer = null;
        const scheduleApply = () => {
            if (resizeTimer) window.clearTimeout(resizeTimer);
            resizeTimer = window.setTimeout(() => {
                resizeTimer = null;
                applyViewportLayoutMode();
            }, 60);
        };

        window.addEventListener('resize', scheduleApply, { passive: true });
        window.addEventListener('orientationchange', scheduleApply, { passive: true });
        window.addEventListener('load', applyViewportLayoutMode, { passive: true });
        applyViewportLayoutMode();
    }

    function isMobileShellViewport() {
        if (typeof window === 'undefined') return false;
        return (window.innerWidth || document.documentElement.clientWidth || 0) <= 600; // phones only: the menu is a drawer there
    }

    function refreshMobileSidebarControls() {
        if (typeof document === 'undefined' || !document.body) return;

        const body = document.body;
        const sidebar = document.querySelector('.sidebar');
        const fab = document.getElementById('mobileSidebarFab');
        const backdrop = document.getElementById('mobileSidebarBackdrop');
        const enabled = Boolean(sidebar) && isMobileShellViewport();
        const open = enabled && sidebar.classList.contains('mobile-open');

        body.classList.toggle('mobile-sidebar-enabled', enabled);
        body.classList.toggle('mobile-sidebar-open', open);

        if (sidebar) {
            sidebar.id = sidebar.id || 'appSidebar';
            sidebar.setAttribute('aria-hidden', enabled && !open ? 'true' : 'false');
        }

        if (fab) {
            fab.hidden = !enabled;
            fab.setAttribute('aria-expanded', open ? 'true' : 'false');
            fab.setAttribute('aria-controls', sidebar?.id || 'appSidebar');
        }

        if (backdrop) {
            backdrop.hidden = !open;
        }
    }

    function ensureMobileSidebarControls() {
        if (typeof document === 'undefined' || !document.body) return;

        let fab = document.getElementById('mobileSidebarFab');
        if (!fab) {
            fab = document.createElement('button');
            fab.id = 'mobileSidebarFab';
            fab.type = 'button';
            fab.className = 'mobile-sidebar-fab';
            fab.setAttribute('aria-label', 'Open sidebar menu');
            fab.innerHTML = '<i class="bi bi-list"></i>';
            fab.onclick = () => exports.toggleSidebar();
            document.body.appendChild(fab);
        }

        let backdrop = document.getElementById('mobileSidebarBackdrop');
        if (!backdrop) {
            backdrop = document.createElement('button');
            backdrop.id = 'mobileSidebarBackdrop';
            backdrop.type = 'button';
            backdrop.className = 'mobile-sidebar-backdrop';
            backdrop.hidden = true;
            backdrop.setAttribute('aria-label', 'Close sidebar menu');
            backdrop.onclick = () => exports.closeSidebar();
            document.body.appendChild(backdrop);
        }

        if (!document.body.hasAttribute('data-mobile-sidebar-esc-bound')) {
            document.body.setAttribute('data-mobile-sidebar-esc-bound', 'true');
            document.addEventListener('keydown', (event) => {
                if (event.key === 'Escape') {
                    exports.closeSidebar();
                }
            });
        }

        if (!document.body.hasAttribute('data-mobile-sidebar-swipe-bound')) {
            document.body.setAttribute('data-mobile-sidebar-swipe-bound', 'true');
            let touchStartX = 0;
            let touchStartY = 0;
            let touchEndX = 0;
            let touchEndY = 0;

            document.addEventListener('touchstart', (e) => {
                if (!e.touches || e.touches.length !== 1) return;
                touchStartX = e.touches[0].clientX;
                touchStartY = e.touches[0].clientY;
                touchEndX = touchStartX;
                touchEndY = touchStartY;
            }, { passive: true });

            document.addEventListener('touchmove', (e) => {
                if (!e.touches || e.touches.length !== 1) return;
                touchEndX = e.touches[0].clientX;
                touchEndY = e.touches[0].clientY;
            }, { passive: true });

            document.addEventListener('touchend', () => {
                const diffX = touchEndX - touchStartX;
                const diffY = Math.abs(touchEndY - touchStartY);
                if (diffY > 90) return;
                
                const sb = document.querySelector('.sidebar');
                if (!sb) return;

                if (touchStartX < 35 && diffX > 60 && isMobileShellViewport()) {
                    sb.classList.add('mobile-open');
                    refreshMobileSidebarControls();
                } else if (diffX < -60 && sb.classList.contains('mobile-open') && isMobileShellViewport()) {
                    sb.classList.remove('mobile-open');
                    refreshMobileSidebarControls();
                }
            }, { passive: true });
        }

        refreshMobileSidebarControls();
    }

    function setSidebarCollapsed(sb, collapsed) {
        sb.classList.toggle('collapsed', collapsed);
        document.body.classList.toggle('sidebar-collapsed', collapsed);
        try { localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(collapsed)); } catch (_) { /* private mode */ }
    }

    exports.closeSidebar = () => {
        const sb = document.querySelector('.sidebar');
        if (!sb) return;
        sb.classList.remove('mobile-open');
        refreshMobileSidebarControls();
    };

    exports.toggleSidebar = () => {
        const sb = document.querySelector('.sidebar');
        if (sb) {
            if (isMobileShellViewport()) {
                sb.classList.toggle('mobile-open');
                refreshMobileSidebarControls();
            } else {
                setSidebarCollapsed(sb, !sb.classList.contains('collapsed'));
                applyViewportLayoutMode();
            }
        }
    };

    // Start Auto-Logout Monitor
    if (typeof document !== 'undefined') {
        try { exports.auth.initAutoLogout(); } catch (e) { console.error(e); }
        try { ensureViewportLayoutWatcher(); } catch (e) { console.error(e); }
        // Inject the drawer FAB/backdrop on any page that has a sidebar,
        // even if it renders its own static markup instead of the app shell.
        const bootMobileSidebar = () => {
            try {
                if (document.querySelector('.sidebar')) ensureMobileSidebarControls();
            } catch (e) { console.error(e); }
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', bootMobileSidebar, { once: true });
        } else {
            bootMobileSidebar();
        }
    }

    // --- Store (Frontend State) ---
    exports.store = {
        get me() { return exports.auth.getUser(); }
    };

    // --- Toast ---
    // --- Global Loader ---
    let loaderCount = 0;
    function createLoader() {
        if (document.getElementById('global-loader')) return;
        const div = document.createElement('div');
        div.id = 'global-loader';
        div.innerHTML = `
            <div class="loader-content">
                <div class="loader-icon-container">
                    <div class="loader-icon"><i class="bi bi-stars"></i></div>
                    <div class="loader-glow"></div>
                </div>
                <div class="loader-text">${BRAND_NAME}</div>
                <div class="loader-sub">
                    Loading Experience
                </div>
                <div class="loader-progress-container">
                    <div class="loader-progress-bar"></div>
                </div>
            </div>
        `;
        document.body.appendChild(div);
    }

    function toggleLoader(show) {
        if (show) {
            loaderCount++;
            createLoader();
            const l = document.getElementById('global-loader');
            if (l) requestAnimationFrame(() => {
                if (loaderCount > 0) l.classList.add('visible');
            });
        } else {
            loaderCount = Math.max(0, loaderCount - 1);
            if (loaderCount === 0) {
                const l = document.getElementById('global-loader');
                if (l) l.classList.remove('visible');
            }
        }
    }

    const PREMIUM_MOTION_SELECTORS = [
        '.header',
        '.card',
        '.modal-content',
        '.machine',
        '.line-row',
        '.section',
        '.panel',
        '.tile',
        '.widget',
        '.stat-card',
        '.stats-card',
        '.metric-card',
        '.summary-card',
        '.chart-card',
        '.dashboard-card',
        '.info-card',
        '.table-card',
        '.table-wrap',
        '.form-group',
        '.filters',
        '.filter-bar',
        '.hero',
        '.hero-card'
    ];
    let premiumMotionObserver = null;
    let premiumMotionMutationObserver = null;
    let premiumMotionRefreshTimer = null;

    function revealMotionTarget(node) {
        if (!(node instanceof HTMLElement) || node.classList.contains('motion-visible')) return;
        requestAnimationFrame(() => node.classList.add('motion-visible'));
    }

    function collectMotionTargets(root = document) {
        const seen = new Set();
        const targets = [];
        const scopes = [];

        if (root && typeof root.matches === 'function') {
            scopes.push(root);
        }
        if (!root || typeof root.querySelectorAll !== 'function') {
            scopes.push(document);
        } else if (root !== document) {
            scopes.push(root);
        } else {
            scopes.push(document);
        }

        PREMIUM_MOTION_SELECTORS.forEach(selector => {
            scopes.forEach(scope => {
                try {
                    if (scope !== document && typeof scope.matches === 'function' && scope.matches(selector) && !seen.has(scope)) {
                        seen.add(scope);
                        targets.push(scope);
                    }
                    const nodes = scope.querySelectorAll ? scope.querySelectorAll(selector) : [];
                    nodes.forEach(node => {
                        if (!seen.has(node)) {
                            seen.add(node);
                            targets.push(node);
                        }
                    });
                } catch (_err) {
                    // Ignore invalid selector usage for individual scopes
                }
            });
        });

        return targets;
    }

    function refreshPremiumMotion(root = document) {
        if (typeof document === 'undefined' || !document.body) return;
        const reduceMotion = typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        let order = 0;
        const toMeasure = [];

        collectMotionTargets(root).forEach(node => {
            if (!(node instanceof HTMLElement)) return;
            if (node.id === 'global-loader' || node.closest('#global-loader, [data-no-motion]')) return;
            if (node.dataset.motionBound === 'true' && node.classList.contains('motion-visible')) { order++; return; }
            if (node.dataset.motionBound !== 'true') {
                node.dataset.motionBound = 'true';
                node.classList.add('motion-target');
            }
            node.style.setProperty('--motion-order', String(order % 7));
            order++;

            if (reduceMotion) {
                node.classList.add('motion-visible');
                return;
            }

            if (!premiumMotionObserver) {
                revealMotionTarget(node);
                return;
            }

            premiumMotionObserver.observe(node);
            toMeasure.push(node);
        });

        // Read positions only after every write above, so the page is laid out once.
        const limit = window.innerHeight * 0.9;
        toMeasure.filter(node => node.getBoundingClientRect().top <= limit).forEach(node => {
            revealMotionTarget(node);
            premiumMotionObserver.unobserve(node);
        });
    }

    function schedulePremiumMotionRefresh(root = document) {
        if (premiumMotionRefreshTimer) clearTimeout(premiumMotionRefreshTimer);
        premiumMotionRefreshTimer = setTimeout(() => refreshPremiumMotion(root), 40);
    }

    function initPremiumMotion() {
        if (typeof document === 'undefined' || !document.body) return;
        if (document.body.dataset.premiumMotionInit === 'true') return;
        document.body.dataset.premiumMotionInit = 'true';

        const reduceMotion = typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        if (!reduceMotion && 'IntersectionObserver' in window) {
            premiumMotionObserver = new IntersectionObserver(entries => {
                entries.forEach(entry => {
                    if (entry.isIntersecting || entry.intersectionRatio > 0.12) {
                        entry.target.classList.add('motion-visible');
                        premiumMotionObserver.unobserve(entry.target);
                    }
                });
            }, {
                threshold: 0.12,
                rootMargin: '0px 0px -48px 0px'
            });
        }

        if (!reduceMotion && 'MutationObserver' in window) {
            premiumMotionMutationObserver = new MutationObserver(mutations => {
                for (const mutation of mutations) {
                    const hasElementNode = Array.from(mutation.addedNodes || []).some(node => node && node.nodeType === 1);
                    if (hasElementNode) {
                        schedulePremiumMotionRefresh(document);
                        break;
                    }
                }
            });
            premiumMotionMutationObserver.observe(document.body, { childList: true, subtree: true });
        }

        requestAnimationFrame(() => document.body.classList.add('motion-ready'));
        refreshPremiumMotion(document);
    }

    exports.motion = {
        init: initPremiumMotion,
        refresh: schedulePremiumMotionRefresh
    };

    // Auto-Init Loader on Script Run
    if (typeof document !== 'undefined') {
        createLoader();
        const l = document.getElementById('global-loader');
        if (l) l.classList.add('visible');
        loaderCount = 1;

        // 1. Force Clear Safety (Stop "Unlimited Time" Loading)
        // If something hangs for > 5 seconds, kill the loader
        setTimeout(() => {
            if (loaderCount > 0) {
                console.warn('Loader Stuck? Forcing clear.');
                loaderCount = 0;
                toggleLoader(false);
            }
        }, 5000);

        // 2. DOMContentLoaded (Also Super Fast)
        document.addEventListener('DOMContentLoaded', () => {
            initPremiumMotion();
            schedulePremiumMotionRefresh(document);
            toggleLoader(false);
        });

        // 3. Window Load (Fallback)
        window.addEventListener('load', () => {
            schedulePremiumMotionRefresh(document);
            toggleLoader(false);
        });

        // 4. Ultimate Fallback (1.5s max)
        setTimeout(() => { if (loaderCount > 0) toggleLoader(false); }, 1500);

        if (document.readyState !== 'loading') {
            initPremiumMotion();
            schedulePremiumMotionRefresh(document);
        }
    }

    // --- Toast ---
    function toast(msg, type = 'info') {
        const div = document.createElement('div');
        div.style.position = 'fixed';
        div.style.bottom = '20px';
        div.style.right = '20px';
        div.style.padding = '12px 24px';
        div.style.borderRadius = '8px';
        div.style.color = '#fff';
        div.style.background = type === 'error' ? '#ef4444' : '#22c55e';
        div.style.boxShadow = '0 4px 6px rgba(0,0,0,0.1)';
        div.style.zIndex = '9999';
        div.textContent = msg;
        document.body.appendChild(div);
        setTimeout(() => div.remove(), 3000);
    }
    exports.toast = toast;
    exports.toggleLoader = toggleLoader;

    // --- UI Helpers ---
    exports.ui = {
        /**
         * Enables click-to-select behavior on rows
         * @param {string|HTMLElement} container Selector or Element containing the rows
         * @param {string} itemSelector Selector for the individual rows
         */
        enableRowSelection: (container, itemSelector) => {
            const root = typeof container === 'string' ? document.querySelector(container) : container;
            if (!root) return;

            // Remove existing listeners to prevent duplicates (rudimentary way)
            // Ideally we check if attached, but delegation makes it safe to just re-attach or rely on one-time init.
            // We'll use a simple attribute check
            if (root.hasAttribute('data-row-select-init')) return;
            root.setAttribute('data-row-select-init', 'true');

            function handleSelect(e) {
                const row = e.target.closest(itemSelector);
                if (!row) return;

                // Clear all siblings
                root.querySelectorAll(itemSelector).forEach(r => r.classList.remove('selected'));

                // Select clicked
                row.classList.add('selected');
            }

            root.addEventListener('click', handleSelect);
            root.addEventListener('dblclick', handleSelect); // Redundant but explicit for users ensuring double click works
        }
    };

    // --- Navigation Config ---
    const MENU_CONFIG = [
        {
            id: 'dashboard',
            label: 'Dashboard',
            icon: 'bi-grid-1x2-fill',
            href: 'index.html',
            items: [
                { id: 'dash_workspace', label: 'Role Workspace', icon: 'bi-compass', href: 'workspace.html' },
                { id: 'dash_planning', label: 'Planning', icon: 'bi-calendar3', href: 'index.html?view=planning' },
                { id: 'dash_moulding', label: 'Moulding', icon: 'bi-box-seam', href: 'production_dashboard.html' },
                { id: 'dash_shifting', label: 'Shifting', icon: 'bi-arrow-left-right', href: 'index.html?view=shifting' },
                { id: 'dash_packing', label: 'Packing', icon: 'bi-box2-fill', href: 'index.html?view=packing' }
            ]
        },
        {
            id: 'planning',
            label: 'Planning Board',
            icon: 'bi-calendar-week',
            href: 'planning.html',
            items: [
                { id: 'plan_create', label: 'Create Plan', icon: 'bi-plus-circle', href: 'planning.html?action=create' },
                { id: 'plan_order_tracker', label: 'Order Tracker', icon: 'bi-diagram-3', href: 'order_tracker.html' },
                { id: 'plan_transfers', label: 'Factory Transfers', icon: 'bi-arrow-left-right', href: 'plan_transfers.html' },
                { id: 'plan_master', label: 'Master Plan', icon: 'bi-table', href: 'planning.html?view=master' },
                { id: 'plan_timeline', label: 'Machine Timeline', icon: 'bi-clock-history', href: 'planning.html?view=timeline' },
                { id: 'plan_excel_timeline', label: 'Excel View Timeline', icon: 'bi-grid-3x3-gap-fill', href: 'planning.html?view=excel_timeline' },
                { id: 'plan_map', label: 'Machine Grid', icon: 'bi-grid-3x3', href: 'planning.html?view=map' },
                { id: 'plan_jc_approval', label: 'Pending Plan Approval', icon: 'bi-shield-check', href: 'planning.html#view=pending_plan_approval' },
                { id: 'plan_print_jc', label: 'Print JobCard', icon: 'bi-printer', href: 'planning.html#view=print_jc' },
                { id: 'plan_completed', label: 'Complete Production Plan', icon: 'bi-check-circle-fill', href: 'planning.html?view=prod_complete' },
                { id: 'mould_drop', label: 'Mould Change Report', icon: 'bi-exclamation-triangle', href: 'planning.html?view=mould_change' },
                { id: 'plan_job_sheet', label: 'Job Sheet', icon: 'bi-file-earmark-spreadsheet', href: 'planning.html?view=job_sheet' }
            ]
        },
        {
            id: 'npd',
            label: 'NPD',
            icon: 'bi-lightbulb',
            href: 'npd.html',
            items: [
                { id: 'npd_tracker', label: 'NPD Tracker', icon: 'bi-kanban', href: 'npd.html' }
            ]
        },
        {
            id: 'analyze',
            label: 'Analyze',
            icon: 'bi-bar-chart-fill',
            href: 'analyze.html',
            items: [
                { id: 'ana_pulse', label: 'Pulse Live Tracker', icon: 'bi-activity', href: 'pulse.html' },
                { id: 'ana_order', label: 'Order Analyze', icon: 'bi-cart', href: 'analyze.html?view=order' },
                { id: 'ana_mould', label: 'Mould Analyze', icon: 'bi-diagram-3', href: 'analyze.html?view=mould' },
                { id: 'ana_sup', label: 'Supervisor Analyze', icon: 'bi-person-badge', href: 'analyze.html?view=supervisor' },
                { id: 'ana_plant', label: 'Plant Analyze', icon: 'bi-building', href: 'analyze.html?view=plant' },
                { id: 'ana_machine', label: 'Machine Analyze', icon: 'bi-cpu', href: 'analyze.html?view=machine' },
                { id: 'ana_downtime', label: 'Downtime Analyze', icon: 'bi-hourglass-split', href: 'analyze.html?view=downtime' }
            ]
        },
        {
            id: 'raw_material',
            label: 'Raw Material',
            icon: 'bi-moisture',
            href: 'raw_material_jobwise.html',
            items: [
                { id: 'rm_jobwise', label: 'Jobwise RM', icon: 'bi-clipboard-check', href: 'raw_material_jobwise.html' }
            ]
        },
        {
            id: 'dpr',
            label: 'DPR',
            icon: 'bi-file-earmark-bar-graph',
            href: 'dpr.html?view=summary',
            items: [
                { id: 'dpr_hourly', label: 'DPR Hourly', icon: 'bi-clock-history', href: 'dpr.html?view=hourly' },
                { id: 'dpr_summary', label: 'Compliance Summary', icon: 'bi-calendar-check', href: 'dpr.html?view=summary' },
                { id: 'dpr_daily_rep', label: 'Daily Report (NEW)', icon: 'bi-bar-chart-fill', href: 'dpr_daily_report.html' },
                { id: 'dpr_daily_detail', label: 'Daily Report (Detailed)', icon: 'bi-clipboard2-data-fill', href: 'dpr_daily_report_detail.html' },
                { id: 'one_page_report', label: 'One Page Report', icon: 'bi-file-earmark-text-fill', href: 'one_page_report.html' },
                { id: 'std_label_print', label: 'Print STD Label', icon: 'bi-printer', href: 'std_label_print.html' },
                { id: 'dpr_job_sum', label: 'Job Summary', icon: 'bi-file-earmark-medical', href: 'job_summary.html' },
                { id: 'dpr_job_active_req', label: 'Job Active Request', icon: 'bi-lightning-charge-fill', href: 'job_active_requests.html' },
                { id: 'dpr_setup', label: 'DPR Setup', icon: 'bi-folder-check', href: 'dpr.html?view=setup' },
                { id: 'dpr_settings', label: 'DPR Settings', icon: 'bi-gear', href: 'dpr.html?view=settings' }
            ]
        },
        {
            id: 'purchase',
            label: 'Purchase',
            icon: 'bi-bag-fill',
            href: 'purchase_orders.html',
            items: [
                { id: 'purch_vendors', label: 'Vendor Master', icon: 'bi-person-lines-fill', href: 'purchase_vendors.html' },
                { id: 'purch_orders', label: 'Purchase Orders', icon: 'bi-cart', href: 'purchase_orders.html' },
                { id: 'purch_grn', label: 'GRN / Update', icon: 'bi-check2-square', href: 'purchase_grn.html' },
                { id: 'purch_reports', label: 'Purchase Reports', icon: 'bi-file-earmark-bar-graph', href: 'purchase_reports.html' }
            ]
        },
        {
            id: 'billing_barcode',
            label: 'Billing Barcode',
            icon: 'bi-upc-scan',
            href: 'billing_barcode.html',
            items: [
                { id: 'bill_barcode', label: 'Billing Barcode', icon: 'bi-printer-fill', href: 'billing_barcode.html' },
                { id: 'bill_master', label: 'Billing Printing Master', icon: 'bi-database', href: 'billing_barcode_master.html' }
            ]
        },
        {
            id: 'masters',
            label: 'Masters',
            icon: 'bi-database-fill',
            href: 'masters.html',
            items: [
                { id: 'master_order', label: 'Order Master', icon: 'bi-cart-fill', href: 'masters.html?type=orders' },
                { id: 'master_machine', label: 'Machine Master', icon: 'bi-hdd-network', href: 'masters.html?type=machines' },
                { id: 'master_orjr', label: 'OR-JR Status', icon: 'bi-graph-up', href: 'masters.html?type=orjr' },
                { id: 'master_erp_jr_status', label: 'JR Status ERP', icon: 'bi-cloud-arrow-down', href: 'masters.html?type=erpjrstatus' },
                { id: 'master_erp_jr_summary', label: 'JR Summary ERP', icon: 'bi-cloud-arrow-down', href: 'masters.html?type=erpjrsummary' },
                { id: 'master_erp_jr_details', label: 'OR JR Details ERP', icon: 'bi-cloud-arrow-down', href: 'masters.html?type=erpjrdetails' },
                { id: 'master_erp_bom', label: 'BOM ERP', icon: 'bi-cloud-arrow-down', href: 'masters.html?type=erpbom' },
                { id: 'master_erp_mould_item', label: 'Mould Item Master ERP', icon: 'bi-cloud-arrow-down', href: 'masters.html?type=erpmoulditem' },
                { id: 'master_erp_item', label: 'ERP Item Master', icon: 'bi-cloud-arrow-down', href: 'masters.html?type=erpitem' },
                { id: 'master_erp_variant', label: 'ERP Variant Master', icon: 'bi-cloud-arrow-down', href: 'masters.html?type=erpvariant' },
                { id: 'master_erp_party', label: 'ERP Party Master', icon: 'bi-cloud-arrow-down', href: 'masters.html?type=erpparty' },
                { id: 'master_erp_rate', label: 'ERP Rate Master', icon: 'bi-cloud-arrow-down', href: 'masters.html?type=erprate' },
        { id: 'master_orjr_wise_summary', label: 'ORJR Wise Summary', icon: 'bi-table', href: 'masters.html?type=orjrwise' },
        { id: 'master_orjr_wise_detail', label: 'ORJR Wise Detail', icon: 'bi-file-earmark-richtext', href: 'masters.html?type=orjrwisedetail' },
        { id: 'master_jc_detail', label: 'JC Detail', icon: 'bi-journal-richtext', href: 'masters.html?type=jcdetails' },
        { id: 'master_boplanning_detail', label: 'BO Planning Detail', icon: 'bi-clipboard-data', href: 'masters.html?type=boplanningdetail' },
                { id: 'master_wip_stock', label: 'WIP Stock', icon: 'bi-box-seam-fill', href: 'masters.html?type=wipstock' },
                { id: 'master_mould', label: 'Mould Master', icon: 'bi-gem', href: 'masters.html?type=moulds' },
                { id: 'master_labour_parties', label: 'Labour Parties', icon: 'bi-people-fill', href: 'masters.html?type=labour-parties' },
                { id: 'master_shifting_locations', label: 'Shifting Locations', icon: 'bi-geo-alt', href: 'masters.html?type=shifting-locations' }
            ]
        },
        {
            id: 'management',
            label: 'Management',
            icon: 'bi-diagram-3-fill',
            href: 'management.html',
            visibleIf: (user) => isSuperadminUser(user),
            items: [
                { id: 'mgmt_people', label: 'People (Factory-wise)', icon: 'bi-people-fill', href: 'management.html?tab=people' },
                { id: 'mgmt_chart', label: 'Org Chart', icon: 'bi-diagram-3', href: 'management.html?tab=chart' },
                { id: 'mgmt_setup', label: 'Setup', icon: 'bi-sliders', href: 'management.html?tab=setup' }
            ]
        },
        {
            id: 'maintenance',
            label: 'Maintenance',
            icon: 'bi-wrench-adjustable-circle',
            href: 'maintenance.html?type=machine',
            items: [
                { id: 'maint_machine', label: 'Machine Maintenance', icon: 'bi-gear-wide-connected', href: 'maintenance.html?type=machine' },
                { id: 'maint_mould', label: 'Mould Maintenance', icon: 'bi-gem', href: 'maintenance.html?type=mould' }
            ]
        },
        {
            id: 'quality',
            label: 'Quality',
            icon: 'bi-check-circle-fill',
            href: 'Quality.html',
            items: [
                { id: 'qc_dash', label: 'QC Dashboard', icon: 'bi-grid-1x2', href: 'Quality.html?view=dashboard' },
                { id: 'qc_comp', label: 'Compliance Summary', icon: 'bi-table', href: 'Quality.html?view=compliance' },
                { id: 'qc_online', label: 'Online QC Report', icon: 'bi-ui-checks-grid', href: 'Quality.html?view=onlineqc' },
                { id: 'qc_hold', label: 'Hold', icon: 'bi-sign-stop', href: 'Quality.html?view=holds' },
                { id: 'qc_hour', label: 'Quality Hourly', icon: 'bi-clock-history', href: 'Quality.html?view=hourly' },
                { id: 'qc_fpa', label: 'FPA', icon: 'bi-clipboard-check', href: 'fpa.html' },
                { id: 'qc_setup_rep', label: 'Setup STD vs Actual', icon: 'bi-rulers', href: 'qc_setup_report.html' },
                { id: 'qc_memo', label: 'MEMO', icon: 'bi-journal-text', href: 'qc_memo.html' },
                { id: 'qc_labels', label: 'Label Print Station', icon: 'bi-printer', href: 'qc_label_station.html' },
                { id: 'qc_app', label: 'Supervisor App', icon: 'bi-phone', href: 'QCSupervisor.html' }
            ]
        },
        {
            id: 'hr',
            label: 'HR',
            icon: 'bi-people-fill',
            href: 'hr.html',
            items: [
                { id: 'hr_kra', label: 'KRA Performance', icon: 'bi-clipboard-data', href: 'hr_performance.html' },
                { id: 'hr_attendance', label: 'Attendance & Leave', icon: 'bi-calendar2-check', href: 'hr_attendance.html' },
                { id: 'hr_payroll', label: 'Payroll', icon: 'bi-wallet2', href: 'hr_payroll.html' },
                { id: 'hr_exit', label: 'Exit & Settlement', icon: 'bi-box-arrow-right', href: 'hr_exit.html' },
                { id: 'hr_recruit', label: 'Recruitment', icon: 'bi-person-plus', href: 'hr_recruit.html' },
                { id: 'hr_punch', label: 'Punch & Devices', icon: 'bi-fingerprint', href: 'hr_punch.html' },
                { id: 'hr_contract', label: 'Contract Labour', icon: 'bi-person-badge', href: 'hr_contract.html' },
                { id: 'hr_expenses', label: 'Expenses & Assets', icon: 'bi-receipt', href: 'hr_expenses.html' },
                {
                    id: 'hr_interview_panel',
                    label: 'Interview Panel',
                    icon: 'bi-person-workspace',
                    href: 'hr_interview_panel.html',
                    visibleIf: (user) => ['admin', 'superadmin', 'hr_manager'].includes(String(user?.role_code || '').toLowerCase())
                },
                { id: 'hr_operators', label: 'Machine Operators', icon: 'bi-person-badge', href: 'hr.html?view=operators' },
                { id: 'hr_scan', label: 'Engineer Scan', icon: 'bi-qr-code-scan', href: 'hr.html?view=scan' },
                { id: 'hr_history', label: 'Scan History', icon: 'bi-clock-history', href: 'hr.html?view=history' }
            ]
        },
        {
            id: 'shifting',
            label: 'Shifting Module',
            icon: 'bi-box-seam',
            href: 'shifting_reports.html',
            items: [
                { id: 'shift_live', label: 'Live Production', icon: 'bi-activity', href: 'shifting_reports.html?view=live' },
                { id: 'shift_reconcile', label: 'Job Reconciliation', icon: 'bi-clipboard-check', href: 'shifting_reports.html?view=reconcile' },
                { id: 'shift_summary', label: 'Shifting Summary', icon: 'bi-table', href: 'shifting_summary.html' },
                { id: 'shift_report', label: 'Shift Report', icon: 'bi-file-earmark-bar-graph', href: 'shifting_shift_report.html' },
                { id: 'shift_manual_entry', label: 'Manual Entry', icon: 'bi-pencil-square', href: 'shifting_manual_entry.html' },
                { id: 'shift_logs', label: 'Shifting Logs', icon: 'bi-clock-history', href: 'shifting_logs.html' }
            ]
        },
        {
            id: 'wip',
            label: 'WIP Internal',
            icon: 'bi-cone-striped', // Construction/WIP Icon
            href: 'wip.html',
            items: [
                { id: 'wip_appr', label: 'Approvals', icon: 'bi-check-circle', href: 'wip.html?view=approvals' },
                { id: 'wip_stock', label: 'Stock View', icon: 'bi-box-seam', href: 'wip.html?view=stock' },
                { id: 'wip_logs', label: 'Outward Logs', icon: 'bi-journal-text', href: 'wip.html?view=logs' }
            ]
        },
        {
            id: 'reports',
            label: 'Reports',
            icon: 'bi-file-earmark-bar-graph',
            href: 'reports.html',
            items: [
                { id: 'rep_wip', label: 'WIP Report', icon: 'bi-box-seam', href: 'reports.html?view=wip' },
                { id: 'rep_jms_plan', label: 'JMS Plan', icon: 'bi-clipboard2-data', href: 'reports.html?view=jms-plan' }
            ]
        },
        {
            // IT Helpdesk: everyone raises and follows their own IT tickets. Not in
            // PATH_APP_MAP, so no app permission is needed. The IT items show for the IT
            // team (it_helpdesk.html remembers the role in localStorage 'jms_it_role').
            id: 'it_helpdesk',
            label: 'IT Helpdesk',
            icon: 'bi-headset',
            href: 'it_helpdesk.html',
            items: [
                { id: 'it_mine', label: 'My Tickets', icon: 'bi-ticket-detailed', href: 'it_helpdesk.html#mine' },
                { id: 'it_raise', label: 'Raise a Ticket', icon: 'bi-plus-circle', href: 'it_helpdesk.html#raise' },
                { id: 'it_raise_sw', label: 'Raise a Software Query', icon: 'bi-code-square', href: 'it_helpdesk.html#raise-software' },
                { id: 'it_queue', label: 'IT Queue', icon: 'bi-inboxes', href: 'it_helpdesk.html#queue', visibleIf: (user) => isSuperadminUser(user) || !!localStorage.getItem('jms_it_role') },
                { id: 'it_tasks', label: 'IT Tasks', icon: 'bi-list-check', href: 'it_helpdesk.html#tasks', visibleIf: (user) => isSuperadminUser(user) || !!localStorage.getItem('jms_it_role') },
                { id: 'it_dash', label: 'IT Head Dashboard', icon: 'bi-speedometer2', href: 'it_helpdesk.html#dashboard', visibleIf: (user) => isSuperadminUser(user) || localStorage.getItem('jms_it_role') === 'head' },
                { id: 'it_team', label: 'IT Team', icon: 'bi-people', href: 'it_helpdesk.html#team', visibleIf: (user) => isSuperadminUser(user) || localStorage.getItem('jms_it_role') === 'head' }
            ]
        },
        {
            // KRA online: everyone fills their own KRA; reviewers, approvers and KRA managers
            // see their tabs inside kra.html (decided by the server). Not in PATH_APP_MAP.
            id: 'kra_online',
            label: 'KRA',
            icon: 'bi-bullseye',
            href: 'kra.html',
            items: [
                { id: 'kra_my', label: 'My KRA', icon: 'bi-pencil-square', href: 'kra.html#my' },
                { id: 'kra_month', label: 'Month Sheet', icon: 'bi-table', href: 'kra.html#month' },
                { id: 'kra_review', label: 'Review', icon: 'bi-check2-square', href: 'kra.html#review' },
                { id: 'kra_team', label: 'Team', icon: 'bi-people', href: 'kra.html#team' }
            ]
        },
        {
            // Visitor management (MAIN only). Everyone sees visitors who come to meet them
            // and approves them. Book / Gate / Settings show by the roles visitors.html
            // remembers in localStorage 'jms_vm_role' (booker, security, admin).
            id: 'visitors',
            label: 'Visitors',
            icon: 'bi-person-badge',
            href: 'visitors.html',
            items: [
                { id: 'vm_mine', label: 'My Visitors', icon: 'bi-person-lines-fill', href: 'visitors.html#mine' },
                { id: 'vm_approvals', label: 'Approvals', icon: 'bi-check2-square', href: 'visitors.html#approvals' },
                { id: 'vm_book', label: 'Book a Visit', icon: 'bi-calendar-plus', href: 'visitors.html#book', visibleIf: (user) => isAdminLikeUser(user) || /booker|admin/.test(localStorage.getItem('jms_vm_role') || '') },
                { id: 'vm_gate', label: 'Gate Screen', icon: 'bi-shield-check', href: 'visitor_gate.html', visibleIf: (user) => isAdminLikeUser(user) || /security|admin/.test(localStorage.getItem('jms_vm_role') || '') },
                { id: 'vm_register', label: 'Visitor Register', icon: 'bi-journal-text', href: 'visitors.html#register', visibleIf: (user) => isAdminLikeUser(user) || /security|approver|admin/.test(localStorage.getItem('jms_vm_role') || '') },
                { id: 'vm_settings', label: 'Visitor Settings', icon: 'bi-gear', href: 'visitors.html#settings', visibleIf: (user) => isAdminLikeUser(user) || /admin/.test(localStorage.getItem('jms_vm_role') || '') }
            ]
        },
        {
            // Invoice Monitoring (MAIN only): inward vendor invoices from the gate to H.O.
            // Shown to people with any invoice.* right (User Management), not in PATH_APP_MAP.
            id: 'invoice_monitoring',
            label: 'Invoice Monitoring',
            icon: 'bi-receipt',
            href: 'invoice_monitoring.html',
            visibleIf: () => ['gate', 'dock', 'store', 'purchase', 'commercial', 'ho', 'view_all', 'admin'].some((k) => hasRightClient('invoice.' + k)),
            items: [
                { id: 'im_queue', label: 'My Queue', icon: 'bi-inbox', href: 'invoice_monitoring.html#queue', visibleIf: () => ['gate', 'dock', 'store', 'purchase', 'commercial', 'ho', 'admin'].some((k) => hasRightClient('invoice.' + k)) },
                { id: 'im_new', label: 'New Inward', icon: 'bi-camera', href: 'invoice_monitoring.html#new', visibleIf: () => hasRightClient('invoice.gate') || hasRightClient('invoice.admin') },
                { id: 'im_docks', label: 'Dock Board', icon: 'bi-truck', href: 'invoice_monitoring.html#docks', visibleIf: () => ['gate', 'dock', 'view_all', 'admin'].some((k) => hasRightClient('invoice.' + k)) },
                { id: 'im_dash', label: 'Dashboard', icon: 'bi-speedometer2', href: 'invoice_monitoring.html#dashboard' },
                { id: 'im_register', label: 'All Invoices', icon: 'bi-journal-text', href: 'invoice_monitoring.html#register' },
                { id: 'im_reports', label: 'Reports', icon: 'bi-bar-chart-line', href: 'invoice_monitoring.html#reports', visibleIf: () => hasRightClient('invoice.view_all') || hasRightClient('invoice.admin') }
            ]
        },
        {
            // Store Stock: items, QR labels, inward / outward / count (MAIN and LOCAL).
            // Shown to people with any store.* right (User Management), not in PATH_APP_MAP.
            id: 'store_stock',
            label: 'Store Stock',
            icon: 'bi-boxes',
            href: 'store_stock.html',
            visibleIf: () => ['view', 'inward', 'outward', 'adjust', 'master', 'location'].some((k) => hasRightClient('store.' + k)),
            items: [
                { id: 'st_dash', label: 'Dashboard', icon: 'bi-speedometer2', href: 'store_stock.html#dashboard' },
                { id: 'st_in', label: 'Inward', icon: 'bi-box-arrow-in-down', href: 'store_stock.html#in', visibleIf: () => hasRightClient('store.inward') },
                { id: 'st_out', label: 'Outward', icon: 'bi-box-arrow-up', href: 'store_stock.html#out', visibleIf: () => hasRightClient('store.outward') },
                { id: 'st_count', label: 'Stock Count', icon: 'bi-clipboard-check', href: 'store_stock.html#count', visibleIf: () => hasRightClient('store.adjust') },
                { id: 'st_all', label: 'All Stock', icon: 'bi-boxes', href: 'store_stock.html#all' },
                { id: 'st_stock', label: 'All Items & Stock', icon: 'bi-table', href: 'store_stock.html#stock' },
                { id: 'st_moves', label: 'All Entries', icon: 'bi-journal-text', href: 'store_stock.html#entries' },
                { id: 'st_report', label: 'Stock Statement', icon: 'bi-bar-chart-line', href: 'store_stock.html#statement' },
                { id: 'st_loc', label: 'Locations', icon: 'bi-geo-alt', href: 'store_stock.html#locations', visibleIf: () => hasRightClient('store.location') },
                { id: 'st_master', label: 'Item Master & Excel', icon: 'bi-file-earmark-excel', href: 'store_stock.html#master', visibleIf: () => hasRightClient('store.master') }
            ]
        },
        {
            // Smart Ops (PO to Sales Order), a separate app: opens in a new tab, signed in.
            id: 'smartops',
            label: 'Smart Ops',
            icon: 'bi-box-arrow-up-right',
            href: '/api/smartops/open',
            newTab: true,
            visibleIf: () => canOpenSmartops(),
            items: []
        },
        {
            // Our own iLovePDF-style tools. Not in PATH_APP_MAP, so every logged-in user
            // sees it (no app permission needed). Runs in the browser on MAIN and LOCAL.
            id: 'pdf_tools',
            label: 'PDF Tools',
            icon: 'bi-file-earmark-pdf-fill',
            href: 'pdf_tools.html',
            items: [
                { id: 'pdf_all', label: 'All PDF Tools', icon: 'bi-grid-3x3-gap-fill', href: 'pdf_tools.html' },
                { id: 'pdf_merge', label: 'Merge PDF', icon: 'bi-union', href: 'pdf_tools.html#merge' },
                { id: 'pdf_split', label: 'Split PDF', icon: 'bi-scissors', href: 'pdf_tools.html#split' },
                { id: 'pdf_compress', label: 'Compress PDF', icon: 'bi-file-zip', href: 'pdf_tools.html#compress' },
                { id: 'pdf_ocr', label: 'OCR PDF', icon: 'bi-fonts', href: 'pdf_tools.html#ocr' },
                { id: 'pdf_organize', label: 'Organize PDF', icon: 'bi-grid-3x3-gap', href: 'pdf_tools.html#organize' },
                { id: 'pdf_jpg2pdf', label: 'JPG to PDF', icon: 'bi-file-earmark-image', href: 'pdf_tools.html#jpg2pdf' },
                { id: 'pdf_pdf2jpg', label: 'PDF to JPG', icon: 'bi-images', href: 'pdf_tools.html#pdf2jpg' },
                { id: 'pdf_pdf2excel', label: 'PDF to Excel', icon: 'bi-file-earmark-spreadsheet', href: 'pdf_tools.html#pdf2excel' },
                { id: 'pdf_edit', label: 'Edit PDF', icon: 'bi-pencil-square', href: 'pdf_tools.html#edit' },
                { id: 'pdf_sign', label: 'Sign PDF', icon: 'bi-pen', href: 'pdf_tools.html#sign' },
                { id: 'pdf_scan', label: 'Scan to PDF', icon: 'bi-camera', href: 'pdf_tools.html#scan' }
            ]
        },
        {
            id: 'users',
            label: 'User Management',
            icon: 'bi-person-gear',
            href: 'users.html',
            items: [
                { id: 'users_list', label: 'Users', icon: 'bi-people', href: 'users.html' },
                // Sign-up requests, who uses chat, last seen, devices and IP (chatSignup.js)
                { id: 'users_chat', label: 'JMS Chat · Users', icon: 'bi-chat-dots', href: 'chat_users.html', visibleIf: (user) => isAdminLikeUser(user) }
            ]
        },
        {
            id: 'activity_monitor',
            label: 'Activity Monitor',
            icon: 'bi-activity',
            href: 'activity-monitor.html',
            visibleIf: (user) => isAdminLikeUser(user),
            items: []
        },
        {
            id: 'chat_admin',
            label: 'Chat Console',
            icon: 'bi-chat-square-text',
            href: 'chat_admin.html',
            visibleIf: (user) => isSuperadminUser(user),
            items: []
        },
        {
            // Temporary demo (sample data): order box vs dispatch box, order value vs
            // sales value. Served by registerOrderSalesDemoRoutes, which checks the
            // session on the server too. Remove together with that module.
            id: 'order_sales_demo',
            label: 'Order vs Sales (demo)',
            icon: 'bi-bar-chart-fill',
            href: '/order-sales-chart',
            visibleIf: (user) => isSuperadminUser(user),
            items: []
        },
        {
            // Full-window chat (like WhatsApp Web): chats, groups, calls, photos, video.
            id: 'jms_chat',
            label: 'JMS Chat',
            icon: 'bi-chat-dots',
            href: 'chat_app.html',
            items: []
        },
        {
            id: 'notifications',
            label: 'Notifications',
            icon: 'bi-bell',
            href: 'notifications.html',
            items: []
        },
        {
            id: 'settings',
            label: 'Settings',
            icon: 'bi-sliders',
            href: 'settings.html',
            visibleIf: (user) => isAdminLikeUser(user),
            items: [
                {
                    id: 'settings_factory',
                    label: 'Create Factory',
                    icon: 'bi-plus-circle',
                    href: 'settings.html?view=factory',
                    visibleIf: (user) => isSuperadminUser(user)
                }
            ]
        },
        {
            id: 'joy',
            label: 'Joy Learning',
            icon: 'bi-stars',
            href: 'joy.html',
            items: [
                { id: 'joy_training', label: 'Training Center', icon: 'bi-cpu-fill', href: 'joy.html?view=train' },
                { id: 'joy_brain', label: 'Brain / My Learning', icon: 'bi-memory', href: 'joy.html?view=brain' },
                { id: 'joy_tutorials', label: 'Tutorials', icon: 'bi-book-half', href: 'joy.html?view=tutorials' },
                { id: 'joy_teach', label: 'Teach & Share', icon: 'bi-easel2-fill', href: 'joy.html?view=teach' },
                { id: 'joy_resources', label: 'Resources', icon: 'bi-box-seam-fill', href: 'joy.html?view=resources' },
                { id: 'joy_community', label: 'Community', icon: 'bi-people-fill', href: 'joy.html?view=community' }
            ]
        },
        {
            id: 'grinding',
            label: 'Grinding',
            icon: 'bi-recycle',
            href: 'grinding.html',
            items: [
                { id: 'grind_job', label: 'Job Wise Rejection', icon: 'bi-list-task', href: 'grinding.html?view=job_rejection' }
            ]
        },
        {
            id: 'packing',
            label: 'Packing',
            icon: 'bi-box2-fill',
            href: 'assembly.html',
            items: [
                { id: 'pack_masters', label: 'Packing Masters', icon: 'bi-box-seam', href: 'packing_masters.html' },
                { id: 'pack_assembly', label: 'Packing Plan', icon: 'bi-grid-3x3-gap-fill', href: 'assembly.html' },
                { id: 'pack_scan', label: 'Station Scanning', icon: 'bi-upc-scan', href: 'scan_station.html' },
                { id: 'pack_scan', label: 'Production Scanning', icon: 'bi-upc', href: 'scanning.html' },
                { id: 'pack_scan', label: 'Scanning List', icon: 'bi-list-ul', href: 'scanning_list.html' },
                { id: 'pack_scan', label: 'Live Screen', icon: 'bi-broadcast', href: 'packing_live.html' },
                { id: 'pack_scan', label: 'Scanning Dashboard', icon: 'bi-speedometer2', href: 'scanning_dashboard.html' },
                { id: 'pack_scan', label: 'Scanner Devices', icon: 'bi-router', href: 'scanner_devices.html' },
                { id: 'pack_scan', label: 'Store Handover', icon: 'bi-box-arrow-right', href: 'packing_handover.html' },
                { id: 'pack_scan', label: 'Packed Stock', icon: 'bi-boxes', href: 'packing_stock.html' },
                { id: 'pack_scan', label: 'Dispatch', icon: 'bi-truck', href: 'packing_dispatch.html' },
                { id: 'pack_scan', label: 'Packing Reports', icon: 'bi-file-earmark-bar-graph', href: 'packing_reports.html' },
                { id: 'pack_barcode', label: 'Barcode Print', icon: 'bi-printer', href: 'barcode_printer.html' },
                { id: 'pack_settings', label: 'Settings', icon: 'bi-gear', href: 'packing_settings.html' }
            ]
        }
    ];

    exports.MENU = MENU_CONFIG; // Export for users.html

    // --- Live pending-FPA badge + notification sound (approver roles only) ---
    let _fpaWatchTimer = null;
    function startFpaPendingWatch(user) {
        const APPROVER_ROLES = ['quality', 'quality_ass__manager', 'admin', 'superadmin'];
        const role = String(user?.role_code || '').toLowerCase();
        const uname = String(user?.username || '').toLowerCase();
        if (!(APPROVER_ROLES.includes(role) || uname === 'superadmin')) return;
        if (_fpaWatchTimer) { clearInterval(_fpaWatchTimer); _fpaWatchTimer = null; }

        const beep = () => {
            try {
                const Ctx = window.AudioContext || window.webkitAudioContext;
                if (!Ctx) return;
                const ac = new Ctx();
                const o = ac.createOscillator(), g = ac.createGain();
                o.type = 'sine'; o.frequency.value = 880;
                g.gain.setValueAtTime(0.0001, ac.currentTime);
                g.gain.exponentialRampToValueAtTime(0.25, ac.currentTime + 0.02);
                g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.45);
                o.connect(g); g.connect(ac.destination);
                o.start(); o.stop(ac.currentTime + 0.47);
            } catch (_) {}
        };
        const render = (n) => {
            const b = document.getElementById('fpa-pending-badge');
            if (!b) return;
            if (n > 0) { b.textContent = '(' + n + ')'; b.style.display = ''; }
            else { b.textContent = ''; b.style.display = 'none'; }
        };
        const poll = async () => {
            try {
                const res = await exports.api.get('/qc/fpa/pending-count');
                if (!res || !res.ok) return;
                const n = Number(res.count) || 0;
                render(n);
                const prev = parseInt(localStorage.getItem('fpa_pending_seen') || '0', 10) || 0;
                if (n > prev) beep();
                localStorage.setItem('fpa_pending_seen', String(n));
            } catch (_) {}
        };
        poll();
        _fpaWatchTimer = setInterval(poll, 30000);
    }

    // --- Render Sidebar ---
    exports.renderShell = (activePage) => {
        const user = exports.auth.getUser();
        const factoryScope = exports.factories.getCurrentScope();
        const allowedFactories = exports.factories.getAllowed();
        const inferredFactoryName = factoryScope.name
            || (allowedFactories.length === 1 ? allowedFactories[0].name : '')
            || (userCanSelectAllFactories(user) ? 'All Factories' : 'No Unit Selected');
        const factoryLabel = String(inferredFactoryName || 'No Unit Selected').toUpperCase();
        const roleLabel = formatSidebarLabel(user.role || user.role_code || 'operator');
        const canSwitchFactory = userCanSwitchFactory(user);
        const canShowEntry = (entry) => {
            try {
                return typeof entry?.visibleIf === 'function' ? entry.visibleIf(user) !== false : true;
            } catch (e) {
                console.warn('Visibility Error:', e);
                return false;
            }
        };

        // Prevent double render (idempotency)
        if (document.querySelector('.sidebar')) {
            ensureMobileSidebarControls();
            applyViewportLayoutMode();
            return;
        }
        console.log('[App] Rendering Shell for:', activePage);

        const parseMenuHref = (href) => {
            const hi = href.indexOf('#');
            const baseAll = hi >= 0 ? href.slice(0, hi) : href;
            const hashStr = hi >= 0 ? href.slice(hi + 1) : '';
            const qi = baseAll.indexOf('?');
            const pathRaw = qi >= 0 ? baseAll.slice(0, qi) : baseAll;
            const path = pathRaw.replace(/^\//, '');
            const query = new URLSearchParams(qi >= 0 ? baseAll.slice(qi + 1) : '');
            const hash = new URLSearchParams(hashStr);
            return { path, query, hash };
        };
        const menuPathMatchesLocation = (menuPath) => {
            const p = (menuPath || '').replace(/^\//, '');
            const cur = (window.location.pathname || '/').replace(/^\//, '');
            if (p === cur) return true;
            const norm = (s) => s.replace(/\.html$/i, '');
            if (norm(p) === norm(cur)) return true;
            const leaf = (s) => (s.includes('/') ? s.split('/').pop() : s) || s;
            return norm(leaf(p)) === norm(leaf(cur));
        };
        const subLinkMatchesLocation = (href) => {
            const { path, query, hash } = parseMenuHref(href);
            const currentSearch = new URLSearchParams(window.location.search);
            const currentHash = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
            if (!menuPathMatchesLocation(path)) return false;
            for (const [key, val] of query.entries()) {
                if (currentSearch.get(key) !== val) return false;
            }
            const hashKeys = [...hash.keys()];
            if (hashKeys.length) {
                for (const key of hashKeys) {
                    if (currentHash.get(key) !== hash.get(key)) return false;
                }
            }
            return true;
        };

        let navHtml = '';
        const isAdmin = exports.auth.isAdminLike(user);
        const perms = user.permissions || {};

        MENU_CONFIG.forEach(menu => {
            if (!canShowEntry(menu)) return;

            // Check Parent Permission (View)
            // Use .can() to respect Role Fallback
            let canViewParent = false;
            try {
                canViewParent = exports.auth.canAccessApp(menu.href || menu.id, user) && exports.auth.can(menu.id, 'view');
                // A page ticked "Allow" in User Management shows in the menu even when its
                // app or View tick is off, so the parent must show too.
                if (!canViewParent && (pageTick(menu.href || '', user) === true
                    || (menu.items || []).some(sub => sub.href && pageTick(sub.href, user) === true))) canViewParent = true;
            } catch (e) { console.warn('Auth Error:', e); }

            if (canViewParent) {
                // Render Items
                let subHtml = '';
                const visibleSubItems = [];
                if (menu.items && menu.items.length > 0) {
                    menu.items.forEach(sub => {
                        if (!canShowEntry(sub)) return;

                        const subTick = sub.href ? pageTick(sub.href, user) : undefined;
                        const canViewSub = subTick !== undefined ? subTick
                            : (exports.auth.canAccessApp(sub.href || menu.href || menu.id, user) && exports.auth.can(sub.id, 'view'));

                        if (canViewSub) {
                            visibleSubItems.push(sub);
                            const subActive = subLinkMatchesLocation(sub.href) ? 'active-link' : '';

                            // FPA sub-item carries a live "pending approvals" badge (see startFpaPendingWatch).
                            const subBadge = (sub.id === 'qc_fpa')
                                ? ` <span id="fpa-pending-badge" style="display:none; background:#dc2626; color:#fff; font-size:0.7rem; font-weight:800; padding:1px 7px; border-radius:10px; margin-left:4px; vertical-align:middle;"></span>`
                                : '';
                            subHtml += `
                            <li>
                                <a href="${sub.href}" target="_self" class="sub-link ${subActive}">
                                    <i class="bi ${sub.icon || 'bi-chevron-right'}" style="font-size:0.9rem; margin-right:6px; opacity:0.8"></i> <span class="nav-text">${sub.label}</span>${subBadge}
                                </a>
                            </li>`;
                        }
                    });
                }

                // Check Matching for Parent Highlighting
                const isParentActive = visibleSubItems.some(sub => subLinkMatchesLocation(sub.href))
                    || (menu.id === activePage);

                const hasSub = subHtml.length > 0;

                navHtml += `
                <li class="nav-item ${isParentActive ? 'active open' : ''} ${hasSub ? 'has-sub' : ''}" data-menu-id="${menu.id}">
                    <div class="nav-link-row">
                        <a href="${menu.href}" ${menu.newTab ? 'target="_blank" rel="noopener"' : 'target="_self"'} class="nav-link-main">
                            <i class="bi ${menu.icon || 'bi-circle'}"></i> 
                            <span class="nav-text">${menu.label}</span>
                        </a>
                        ${hasSub ? `<button type="button" class="sub-toggle-btn" aria-label="Toggle ${menu.label} submenu" onclick="this.closest('.nav-item').classList.toggle('open'); event.stopPropagation(); event.preventDefault();"><i class="bi bi-chevron-down"></i></button>` : ''}
                    </div>
                    ${hasSub ? `<ul class="nav-sub">${subHtml}</ul>` : ''}
                </li>`;
            }
        });

        const html = `
      <div class="brand" style="justify-content: space-between; padding: 18px 15px; align-items:center;">
         <a href="/index.html" class="brand-logo" aria-label="${BRAND_NAME} Home">
             <img src="/assets/jms-logo.png" alt="JMS logo">
             <span>${BRAND_NAME}</span>
         </a>
         <div style="display:flex; align-items:center; gap:8px;">
           <button class="sidebar-close-btn" onclick="JPSMS.closeSidebar()" aria-label="Close Sidebar"><i class="bi bi-x-lg"></i></button>
           <i class="bi bi-list" id="sidebar-toggle" style="font-size:1.5rem; color: var(--sidebar-text); cursor:pointer; transition: color 0.2s;"></i>
         </div>
      </div>
      <div class="sidebar-search-box">
        <div class="search-inner">
          <i class="bi bi-search"></i>
          <input type="text" id="sidebarNavSearch" placeholder="Search modules..." aria-label="Search modules" autocomplete="off">
        </div>
      </div>
      <ul class="nav-links">
        ${navHtml}
      </ul>
      <div class="user-profile">
        <div class="sidebar-avatar-shell">
          <div class="sidebar-avatar-fallback">
            ${escHtml((user.username || 'U').charAt(0).toUpperCase())}
          </div>
          <span class="sidebar-avatar-dot"></span>
        </div>
          <div class="sidebar-user-meta">
          <div class="sidebar-user-name">${escHtml(user.username || 'Guest')}</div>
          <div class="sidebar-role-label" id="jms-role-label" title="${escHtml(roleLabel)}">${escHtml(roleLabel)}</div>
          <div class="sidebar-user-unit" title="${escHtml(inferredFactoryName || 'No Unit Selected')}">${escHtml(inferredFactoryName || 'No Unit Selected')}</div>
        </div>
        
        <div class="sidebar-user-actions">
             ${`
            <button id="jms-factory-switch-btn" onclick="JPSMS.factories.openSwitcher()" class="btn btn-outline" style="display:${canSwitchFactory ? 'inline-block' : 'none'};padding:2px 4px;font-size:0.9rem;border:none;background:transparent;color:var(--sidebar-text);" title="Switch Factory">
                <i class="bi bi-arrow-repeat"></i>
            </button>`}

            <button onclick="JPSMS.auth.showMyDevices()" class="btn btn-outline" style="padding:2px 4px;font-size:1rem;border:none;background:transparent;color:var(--sidebar-text);" title="My Logged-in Devices">
                <i class="bi bi-laptop"></i>
            </button>

            <button onclick="JPSMS.auth.logout()" class="btn btn-outline" style="padding:2px 4px;font-size:1rem;border:none;background:transparent;color:white;" title="Logout">
                <i class="bi bi-box-arrow-right"></i>
            </button>
          </div>
      </div>
      <div id="jms-version-badge" style="padding:10px 16px 6px;text-align:center;font-size:11px;color:rgba(255,255,255,0.35);letter-spacing:0.3px;user-select:none;">
        JMS &nbsp;·&nbsp; <span id="jms-version-text">…</span>
      </div>
      <div class="sidebar-copyright" style="padding:0 16px 14px;text-align:center;font-size:10px;color:rgba(255,255,255,0.22);user-select:none;line-height:1.5;">
        &copy; 2026 Joyo Plastics. All rights reserved.
      </div>
    `;

        const sidebar = document.createElement('div');
        sidebar.className = 'sidebar app-shell-sidebar';
        sidebar.id = 'appSidebar';
        sidebar.innerHTML = html;

        // Live "pending FPA approvals" badge + sound for approver roles.
        try { startFpaPendingWatch(user); } catch (_) {}

        // The factory list stored at login can be stale (access added later, or the login
        // picked one unit). Refresh it so anyone with more than one factory gets the switch.
        if (user && user.username) {
            request('/factories', { skipLoader: true }).then(res => {
                if (!res || !res.ok || !Array.isArray(res.data)) return;
                localStorage.setItem('jpsms_allowed_factories', JSON.stringify(res.data));
                if (res.can_select_all_factories === true) localStorage.setItem('jpsms_can_all_factories', 'true');
                const btn = document.getElementById('jms-factory-switch-btn');
                if (btn && userCanSwitchFactory(user)) btn.style.display = 'inline-block';
            }).catch(() => {});
        }

        // Toggle Logic
        const toggleBtn = sidebar.querySelector('#sidebar-toggle');
        if (toggleBtn) {
            toggleBtn.onclick = () => {
                if (isMobileShellViewport()) {
                    exports.closeSidebar();
                    return;
                }

                setSidebarCollapsed(sidebar, !sidebar.classList.contains('collapsed'));
            };
        }

        /* 
          Note: app.css handles the .collapsed styles:
          - width: 70px
          - hide .brand-logo span, .nav-text, .nav-sub
          - align icons center 
        */

        document.body.prepend(sidebar);
        ensureMobileSidebarControls();
        applyViewportLayoutMode();

        // Sidebar Real-Time Module Search Filter
        const searchInput = sidebar.querySelector('#sidebarNavSearch');
        if (searchInput) {
            searchInput.addEventListener('input', (e) => {
                const query = e.target.value.toLowerCase().trim();
                const items = sidebar.querySelectorAll('.nav-links > .nav-item');
                items.forEach(item => {
                    const mainText = item.querySelector('.nav-link-main .nav-text')?.textContent.toLowerCase() || '';
                    const subItems = item.querySelectorAll('.nav-sub li');
                    let matchedSub = false;
                    subItems.forEach(sub => {
                        const subText = sub.querySelector('.sub-link .nav-text')?.textContent.toLowerCase() || '';
                        if (!query || subText.includes(query)) {
                            sub.style.display = '';
                            if (query && subText.includes(query)) matchedSub = true;
                        } else {
                            sub.style.display = 'none';
                        }
                    });
                    if (!query || mainText.includes(query) || matchedSub) {
                        item.style.display = '';
                        if (query && matchedSub) {
                            item.classList.add('open');
                        }
                    } else {
                        item.style.display = 'none';
                    }
                });
            });
        }

        // Auto-wrap tables on mobile screens for smooth horizontal scrolling
        const ensureMobileTables = () => {
            if (typeof window !== 'undefined' && window.innerWidth <= 768) {
                document.querySelectorAll('table').forEach(tbl => {
                    const parent = tbl.parentElement;
                    if (parent && !parent.classList.contains('table-responsive-mobile') && !parent.classList.contains('table-responsive') && !parent.classList.contains('table-wrap')) {
                        const wrap = document.createElement('div');
                        wrap.className = 'table-responsive-mobile';
                        parent.insertBefore(wrap, tbl);
                        wrap.appendChild(tbl);
                    }
                });
            }
        };
        setTimeout(ensureMobileTables, 250);
        window.addEventListener('resize', ensureMobileTables, { passive: true });

        // Populate version badge + wire up the "What's New" popup
        const versionBadge = document.getElementById('jms-version-badge');
        if (versionBadge) {
            versionBadge.style.cursor = 'pointer';
            versionBadge.title = 'View what\'s new in this version';
            versionBadge.onclick = () => exports.whatsNew.open({ user, manual: true });
        }
        fetch('/api/version').then(r => r.json()).then(v => {
            const el = document.getElementById('jms-version-text');
            if (el) {
                const type = v.serverType === 'LOCAL' ? ' · LOCAL' : '';
                el.textContent = `v${v.version}${type}`;
            }
            // Auto-show the popup once when the running version is newer than what
            // this user has already seen. Access-filtered inside whatsNew.
            exports.whatsNew.maybeShow({ user, version: v.version });
        }).catch(() => {});

        // Resolve the friendly role name (e.g. role_code "quality" → "QC HOD")
        // so the sidebar shows the label configured in User Management instead of
        // a title-cased raw code. Cached on the module so we only fetch once.
        (function applyRoleLabel() {
            const rawCode = String(user.role || user.role_code || 'operator').toLowerCase();
            const setLabel = (map) => {
                const el = document.getElementById('jms-role-label');
                if (!el) return;
                const friendly = map && map[rawCode];
                if (friendly) {
                    el.textContent = friendly;
                    el.title = friendly;
                }
            };
            if (exports.__rolesByCode) { setLabel(exports.__rolesByCode); return; }
            fetch('/api/roles').then(r => r.json()).then(res => {
                const map = {};
                (res && res.data || []).forEach(role => {
                    if (role && role.code) map[String(role.code).toLowerCase()] = role.label || role.code;
                });
                exports.__rolesByCode = map;
                setLabel(map);
            }).catch(() => {});
        })();

        // Inject Hamburger if Header Exists
        setTimeout(() => {
            const header = document.querySelector('.header');
            if (header && !document.getElementById('sidebarToggle')) {
                const btn = document.createElement('button');
                btn.id = 'sidebarToggle';
                btn.className = 'btn icon';
                btn.style.marginRight = '12px';
                btn.style.background = 'transparent';
                btn.style.border = '1px solid var(--border)';
                btn.style.color = 'var(--text-muted)';
                btn.innerHTML = '<i class="bi bi-list" style="font-size:1.2rem"></i>';
                btn.onclick = exports.toggleSidebar;

                // Insert at start
                header.insertBefore(btn, header.firstChild);
            }
        }, 100);

        // CSS for nested menus (injected here for simplicity, or should be in app.css)
        const style = document.createElement('style');
        style.textContent = `
            .nav-sub { list-style:none; padding-left: 15px; margin-top:5px; margin-bottom:10px; }
            .nav-sub li { margin-bottom: 4px; }
            .sub-link { color: var(--sidebar-text); text-decoration: none; font-size: 0.9rem; display:flex; align-items:center; gap:6px; transition:color 0.2s; }
            .sub-link:hover { color: #fff; }
            .sub-link.active-link { color: var(--accent-cyan, #01a8dd) !important; font-weight: 700; background: rgba(255,255,255,0.08); border-radius: 4px; padding-left:4px; }
            .nav-item.active .nav-link-main { color: #fff; font-weight: 600; }
        `;
        document.head.appendChild(style);

        let main = document.querySelector('.main-content');
        if (!main) {
            const wrapper = document.createElement('div');
            wrapper.className = 'main-content';
            wrapper.id = 'pageContent';
            while (document.body.childNodes.length > 1) {
                // Move content
                wrapper.appendChild(document.body.childNodes[1]);
            }
            document.body.appendChild(wrapper);
        } else {
            main.id = 'pageContent';
        }

        schedulePremiumMotionRefresh(document);
    };

    // --- "What's New" popup (release changelog, access-filtered) ---
    (function initWhatsNew() {
        let changelogCache = null;

        function seenKey(user) {
            const id = user?.id || user?.username || 'anon';
            return `jpsms_whatsnew_seen_${id}`;
        }

        // Compare semver strings. Returns 1 if a>b, -1 if a<b, 0 if equal.
        function cmpVersion(a, b) {
            const pa = String(a || '0').split('.').map(n => parseInt(n, 10) || 0);
            const pb = String(b || '0').split('.').map(n => parseInt(n, 10) || 0);
            for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
                const d = (pa[i] || 0) - (pb[i] || 0);
                if (d !== 0) return d > 0 ? 1 : -1;
            }
            return 0;
        }

        async function loadChangelog() {
            if (changelogCache) return changelogCache;
            const res = await fetch('/assets/changelog.json', { cache: 'no-store' });
            changelogCache = await res.json();
            return changelogCache;
        }

        // Keep only modules this user can access; app:'all' is always shown.
        function filterModules(modules, user) {
            return (modules || []).filter(m => {
                if (!m || !Array.isArray(m.changes) || !m.changes.length) return false;
                if (m.app === 'all') return true;
                try { return exports.auth.canAccessApp(m.app, user) === true; }
                catch (_e) { return false; }
            });
        }

        const TYPE_STYLE = {
            feat:        { label: 'New',      bg: '#dcfce7', fg: '#166534' },
            improvement: { label: 'Improved', bg: '#e0f2fe', fg: '#075985' },
            fix:         { label: 'Fix',      bg: '#fef9c3', fg: '#854d0e' },
            perf:        { label: 'Faster',   bg: '#ede9fe', fg: '#5b21b6' },
            security:    { label: 'Security', bg: '#fee2e2', fg: '#991b1b' }
        };

        function injectStyles() {
            if (document.getElementById('whatsNewStyles')) return;
            const st = document.createElement('style');
            st.id = 'whatsNewStyles';
            st.textContent = `
            .wn-backdrop{position:fixed;inset:0;background:rgba(15,23,42,0.55);backdrop-filter:blur(3px);z-index:99999;display:flex;align-items:center;justify-content:center;padding:16px;animation:wnFade .18s ease;}
            @keyframes wnFade{from{opacity:0}to{opacity:1}}
            .wn-card{background:#fff;border-radius:16px;width:min(560px,100%);max-height:88vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 60px rgba(2,6,23,.35);animation:wnPop .22s cubic-bezier(.2,.8,.3,1);}
            @keyframes wnPop{from{opacity:0;transform:translateY(12px) scale(.98)}to{opacity:1;transform:none}}
            .wn-head{background:linear-gradient(135deg,#0ea5e9,#2563eb);color:#fff;padding:20px 22px;position:relative;}
            .wn-head h3{margin:0;font-size:1.15rem;font-weight:800;letter-spacing:.2px;display:flex;align-items:center;gap:8px;}
            .wn-head p{margin:6px 0 0;font-size:.82rem;opacity:.92;}
            .wn-close{position:absolute;top:14px;right:14px;background:rgba(255,255,255,.18);border:none;color:#fff;width:30px;height:30px;border-radius:50%;cursor:pointer;font-size:1rem;line-height:1;display:flex;align-items:center;justify-content:center;transition:background .15s;}
            .wn-close:hover{background:rgba(255,255,255,.32);}
            .wn-body{padding:16px 22px 6px;overflow-y:auto;}
            .wn-ver{margin-bottom:18px;}
            .wn-ver-head{display:flex;align-items:baseline;gap:8px;margin-bottom:10px;}
            .wn-ver-tag{background:#eff6ff;color:#1d4ed8;font-weight:800;font-size:.78rem;padding:2px 9px;border-radius:999px;}
            .wn-ver-date{font-size:.72rem;color:#94a3b8;}
            .wn-ver-title{font-size:.82rem;color:#475569;font-weight:600;}
            .wn-mod{border:1px solid #eef2f7;border-radius:12px;padding:12px 14px;margin-bottom:10px;background:#fbfdff;}
            .wn-mod-head{display:flex;align-items:center;gap:8px;font-weight:700;color:#0f172a;font-size:.92rem;margin-bottom:8px;}
            .wn-mod-head i{color:#2563eb;font-size:1rem;}
            .wn-change{display:flex;gap:8px;align-items:flex-start;padding:4px 0;font-size:.85rem;color:#334155;line-height:1.45;}
            .wn-pill{flex:none;font-size:.64rem;font-weight:800;text-transform:uppercase;letter-spacing:.4px;padding:2px 7px;border-radius:6px;margin-top:1px;}
            .wn-foot{padding:14px 22px 18px;border-top:1px solid #f1f5f9;display:flex;justify-content:flex-end;}
            .wn-btn{background:#2563eb;color:#fff;border:none;border-radius:10px;padding:10px 22px;font-weight:700;font-size:.9rem;cursor:pointer;transition:background .15s;}
            .wn-btn:hover{background:#1d4ed8;}
            .wn-empty{padding:26px 22px;text-align:center;color:#64748b;font-size:.9rem;}
            `;
            document.head.appendChild(st);
        }

        function render(versionsToShow, headline) {
            injectStyles();
            document.getElementById('wnBackdrop')?.remove();

            let inner = '';
            for (const ver of versionsToShow) {
                const mods = ver._modules;
                let modsHtml = '';
                for (const m of mods) {
                    const changes = m.changes.map(c => {
                        const s = TYPE_STYLE[c.type] || { label: c.type || '', bg: '#f1f5f9', fg: '#475569' };
                        return `<div class="wn-change">
                            <span class="wn-pill" style="background:${s.bg};color:${s.fg}">${escHtml(s.label)}</span>
                            <span>${escHtml(c.text)}</span>
                        </div>`;
                    }).join('');
                    modsHtml += `<div class="wn-mod">
                        <div class="wn-mod-head"><i class="bi ${escHtml(m.icon || 'bi-box')}"></i>${escHtml(m.label || m.app)}</div>
                        ${changes}
                    </div>`;
                }
                inner += `<div class="wn-ver">
                    <div class="wn-ver-head">
                        <span class="wn-ver-tag">v${escHtml(ver.version)}</span>
                        <span class="wn-ver-date">${escHtml(ver.date || '')}</span>
                    </div>
                    ${ver.title ? `<div class="wn-ver-title">${escHtml(ver.title)}</div>` : ''}
                    <div style="margin-top:10px">${modsHtml}</div>
                </div>`;
            }

            if (!inner) inner = `<div class="wn-empty">You're all up to date. No new changes for your modules.</div>`;

            const backdrop = document.createElement('div');
            backdrop.className = 'wn-backdrop';
            backdrop.id = 'wnBackdrop';
            backdrop.innerHTML = `
                <div class="wn-card" role="dialog" aria-modal="true" aria-label="What's new">
                    <div class="wn-head">
                        <button class="wn-close" id="wnCloseX" aria-label="Close">&times;</button>
                        <h3><i class="bi bi-stars"></i> What's New</h3>
                        <p>${escHtml(headline)}</p>
                    </div>
                    <div class="wn-body">${inner}</div>
                    <div class="wn-foot"><button class="wn-btn" id="wnGotIt">Got it</button></div>
                </div>`;
            document.body.appendChild(backdrop);

            const close = () => backdrop.remove();
            backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });
            backdrop.querySelector('#wnCloseX').onclick = close;
            backdrop.querySelector('#wnGotIt').onclick = close;
            document.addEventListener('keydown', function onEsc(e) {
                if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onEsc); }
            });
        }

        // Build access-filtered version list from a raw changelog.
        function buildVisible(changelog, user, minExclusiveVersion) {
            const out = [];
            for (const ver of (changelog.versions || [])) {
                if (minExclusiveVersion && cmpVersion(ver.version, minExclusiveVersion) <= 0) continue;
                const mods = filterModules(ver.modules, user);
                if (mods.length) out.push({ ...ver, _modules: mods });
            }
            return out;
        }

        // Manual open (clicking the version badge) — always shows the latest release.
        async function open({ user = exports.auth.getUser(), manual = false } = {}) {
            try {
                const changelog = await loadChangelog();
                const visible = buildVisible(changelog, user, null);
                const latest = visible.slice(0, 1); // show only the newest on manual open
                render(latest.length ? latest : [], manual ? 'Latest updates for your modules' : '');
            } catch (e) {
                console.warn('[WhatsNew] open failed:', e);
                exports.toast && exports.toast('Could not load release notes.', 'error');
            }
        }

        // For a first run (no seen record), only show the latest version by using
        // the version just below the current one as the exclusive floor.
        function cmpFloorForFirstRun(changelog, currentVersion) {
            const below = (changelog.versions || [])
                .map(v => v.version)
                .filter(v => cmpVersion(v, currentVersion) < 0)
                .sort(cmpVersion);
            return below.length ? below[below.length - 1] : null;
        }

        // Auto-show once per new version. Filters by access and by last-seen version.
        async function maybeShow({ user = exports.auth.getUser(), version } = {}) {
            if (!version || !user?.username) return;
            const key = seenKey(user);
            let lastSeen = '';
            try { lastSeen = localStorage.getItem(key) || ''; } catch (_e) {}

            // Already seen this (or newer) version — nothing to do.
            if (lastSeen && cmpVersion(lastSeen, version) >= 0) return;

            try {
                const changelog = await loadChangelog();
                // First-ever login on this device: only surface the current release,
                // don't dump the entire history.
                const floor = lastSeen || cmpFloorForFirstRun(changelog, version);
                const visible = buildVisible(changelog, user, floor).filter(v => cmpVersion(v.version, version) <= 0);

                // Mark as seen regardless, so we don't re-check every page load.
                try { localStorage.setItem(key, version); } catch (_e) {}

                if (visible.length) {
                    render(visible, 'Here\'s what changed in the modules you use');
                }
            } catch (e) {
                console.warn('[WhatsNew] maybeShow failed:', e);
            }
        }

        exports.whatsNew = { open, maybeShow };
    })();

    // --- Notification Helper ---
    function initNotificationBell() {
        const header = document.querySelector('.header');
        if (!header) return;

        // Create container if not exists
        let notifContainer = document.getElementById('notifBellContainer');
        if (!notifContainer) {
            notifContainer = document.createElement('div');
            notifContainer.id = 'notifBellContainer';
            notifContainer.style.cssText = 'position:relative; margin-right:20px; cursor:pointer; display:flex; align-items:center;';
            notifContainer.onclick = () => window.location.href = 'notifications.html';

            notifContainer.innerHTML = `
                <i class="bi bi-bell" style="font-size:1.4rem; color:var(--primary);"></i>
                <span id="notifBadge" style="position:absolute; top:-5px; right:-5px; 
                      background:#ef4444; color:white; font-size:0.7rem; font-weight:700; 
                      padding:1px 5px; border-radius:10px; border:2px solid #f8fafc; display:none; min-width:18px; text-align:center;">0</span>
            `;

            // Insert before user-info
            const userInfo = header.querySelector('.user-info');
            if (userInfo) header.insertBefore(notifContainer, userInfo);
            else header.appendChild(notifContainer);
        }

        checkUnread();
    }

    // Poll for notifications
    async function checkUnread() {
        try {
            const user = exports.auth.getUser();
            if (!user || !user.username) return;

            const res = await exports.api.request('/notifications/unread-count?user=' + user.username, { method: 'GET', skipLoader: true });
            if (res.ok) {
                const count = res.count;
                const badge = document.getElementById('notifBadge');
                if (badge) {
                    badge.innerText = count > 99 ? '99+' : count;
                    badge.style.display = count > 0 ? 'inline-block' : 'none';
                }
            }
        } catch (e) { console.error('Notif poll error', e); }
    }

    // Start Polling Global — only while the tab is visible (background tabs asked every
    // 30 s each: ~16k calls/day on factory-1). Coming back into view refreshes the badge.
    let _lastUnreadCheckAt = Date.now();
    function checkUnreadIfVisible() {
        if (document.hidden) return;
        _lastUnreadCheckAt = Date.now();
        checkUnread();
    }
    setInterval(checkUnreadIfVisible, 30000);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && Date.now() - _lastUnreadCheckAt >= 30000) checkUnreadIfVisible();
    });

    // Decorate RenderShell to add Bell
    const _originalRender = exports.renderShell;
    exports.renderShell = function (page) {
        _originalRender(page);
        schedulePremiumMotionRefresh(document);
        setTimeout(() => {
            initNotificationBell();
            schedulePremiumMotionRefresh(document);
        }, 200);
    };

    // --- Native App JS Bridge ---
    window.JMS_NATIVE = {
        get isNative() {
            return Boolean(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
        },
        async scanBarcode() {
            if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.BarcodeScanner) {
                try {
                    const result = await window.Capacitor.Plugins.BarcodeScanner.scan();
                    return result.text || null;
                } catch (err) {
                    console.warn('[JMS Native] Barcode scan error:', err);
                    return null;
                }
            }
            return null;
        },
        async getGPS() {
            if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Geolocation) {
                try {
                    const pos = await window.Capacitor.Plugins.Geolocation.getCurrentPosition({ enableHighAccuracy: true });
                    return {
                        lat: pos.coords.latitude,
                        lng: pos.coords.longitude,
                        acc: pos.coords.accuracy
                    };
                } catch (err) {
                    console.warn('[JMS Native] Geolocation error:', err);
                    return null;
                }
            }
            return null;
        }
    };

})(window.JPSMS);

// =============================================================================
// Live Tab Sync — Server-Sent Events client.
// Disabled by default because automatic refresh can interrupt local operators
// while they are filling Supervisor, DPR, QC, or Planning forms.
// =============================================================================
(function initJpsmsLiveSync() {
  'use strict';
  if (typeof EventSource === 'undefined') return; // old browser

  function liveSyncEnabled() {
    try {
      if (window.JPSMS_LIVE_SYNC_ENABLED === true) return true;
      var stored = localStorage.getItem('jpsms_live_sync');
      return stored === '1' || stored === 'true';
    } catch (_err) {
      return false;
    }
  }

  var es = null;
  var reconnectDelay = 2000;
  var reconnectTimer = null;
  // Per-module debounce timers so rapid back-to-back mutations only trigger one reload
  var debounceTimers = {};

  function scheduleRefresh(module) {
    clearTimeout(debounceTimers[module]);
    debounceTimers[module] = setTimeout(function () {
      window.dispatchEvent(new CustomEvent('jpsms:live-refresh', { detail: { module: module } }));
    }, 800);
  }

  function connect() {
    if (!liveSyncEnabled()) return;
    if (es) { try { es.close(); } catch (_e) {} }
    es = new EventSource('/api/events');

    es.addEventListener('message', function (e) {
      try {
        var data = JSON.parse(e.data);
        if (data.type === 'refresh' && data.module) {
          scheduleRefresh(data.module);
        }
        if (data.type === 'connected') {
          reconnectDelay = 2000; // reset back-off on successful connect
        }
      } catch (_err) {}
    });

    es.addEventListener('error', function () {
      es.close();
      es = null;
      if (!reconnectTimer) {
        reconnectTimer = setTimeout(function () {
          reconnectTimer = null;
          reconnectDelay = Math.min(reconnectDelay * 1.5, 30000); // exponential back-off, max 30 s
          connect();
        }, reconnectDelay);
      }
    });
  }

  // Only connect when the user is authenticated (token present)
  function maybeConnect() {
    if (!liveSyncEnabled()) return;
    var token = (typeof localStorage !== 'undefined') ? localStorage.getItem('token') : null;
    if (token) connect();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', maybeConnect);
  } else {
    maybeConnect();
  }

  // Reconnect when the tab becomes visible again after being backgrounded
  document.addEventListener('visibilitychange', function () {
    if (!liveSyncEnabled()) return;
    if (!document.hidden && (!es || es.readyState === EventSource.CLOSED)) {
      connect();
    }
  });

  window.JPSMS = window.JPSMS || {};
  window.JPSMS.liveSync = {
    connect: connect,
    enabled: liveSyncEnabled,
    enable: function () {
      try { localStorage.setItem('jpsms_live_sync', '1'); } catch (_err) {}
      connect();
    },
    disable: function () {
      try { localStorage.removeItem('jpsms_live_sync'); } catch (_err) {}
      if (es) { try { es.close(); } catch (_e) {} }
      es = null;
    }
  };
}());

/* ============================================================
   JMS OCEAN — "New version available" message
   For pages that stay open across an update. It only tells the user: the page is never
   refreshed by itself, so a half-filled form is safe.
============================================================ */
(function initUpdateNotice() {
  if (typeof document === 'undefined' || typeof fetch === 'undefined') return;
  try { if (window.top !== window) return; } catch (_e) { return; } // not inside an embedded page

  var CHECK_EVERY_MS = 5 * 60 * 1000;
  var MIN_GAP_MS = 30 * 1000;
  var loaded = null;    // the release this page was opened on
  var dismissed = null; // the release the user chose "Later" for
  var lastCheck = 0;

  // gitSha changes with every release; factory servers may only have the version number.
  function releaseOf(v) {
    return v && v.version ? v.version + '|' + (v.gitSha || '') : null;
  }

  function show(release, version) {
    var old = document.getElementById('jms-update-notice');
    if (old) old.remove();
    var box = document.createElement('div');
    box.id = 'jms-update-notice';
    box.setAttribute('role', 'status');
    box.style.cssText = 'position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:99998;display:flex;flex-wrap:wrap;align-items:center;gap:10px;max-width:calc(100vw - 24px);box-sizing:border-box;padding:12px 14px;border-radius:12px;background:#0f172a;color:#fff;font:600 14px/1.4 system-ui,sans-serif;box-shadow:0 12px 32px rgba(2,6,23,.35);';
    var noPrint = document.createElement('style'); // never on a printed label or report
    noPrint.textContent = '@media print{#jms-update-notice{display:none!important}}';
    var text = document.createElement('span');
    text.textContent = 'New version available (v' + version + '). Save your work, then refresh.';
    var refresh = document.createElement('button');
    refresh.type = 'button';
    refresh.textContent = 'Refresh';
    refresh.style.cssText = 'min-height:36px;padding:6px 16px;border:0;border-radius:8px;background:#2563eb;color:#fff;font:inherit;cursor:pointer;';
    refresh.onclick = function () { window.location.reload(); };
    var later = document.createElement('button');
    later.type = 'button';
    later.textContent = 'Later';
    later.style.cssText = 'min-height:36px;padding:6px 12px;border:1px solid #64748b;border-radius:8px;background:transparent;color:#fff;font:inherit;cursor:pointer;';
    later.onclick = function () { dismissed = release; box.remove(); };
    box.append(noPrint, text, refresh, later);
    document.body.appendChild(box);
  }

  function check() {
    // The first check always runs, so a tab opened in the background knows its release.
    if (loaded && (document.hidden || Date.now() - lastCheck < MIN_GAP_MS)) return;
    lastCheck = Date.now();
    fetch('/api/version', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (v) {
        var release = releaseOf(v);
        if (!release) return;
        if (!loaded) { loaded = release; return; }
        var box = document.getElementById('jms-update-notice');
        if (release === loaded) { if (box) box.remove(); return; } // rolled back
        if (release === dismissed || (box && box.dataset.release === release)) return;
        show(release, v.version);
        document.getElementById('jms-update-notice').dataset.release = release;
      })
      .catch(function () {}); // offline or restarting: try again next time
  }

  check();
  setInterval(check, CHECK_EVERY_MS);
  document.addEventListener('visibilitychange', check);
}());

/* ============================================================
   JMS OCEAN — Activity Heartbeat
   Tracks which user is on which page, every 60 seconds.
   Also fires once immediately on page load (page_open).
   Works on every HTML page that includes app.js.
============================================================ */
(function initActivityHeartbeat() {
  if (typeof document === 'undefined' || typeof fetch === 'undefined') return;
  // Skip login pages
  const _path = window.location.pathname.toLowerCase();
  if (_path.includes('login')) return;

  // Define PATH→APP_ID map FIRST so page_open gets the correct app_id
  window.JPSMS = window.JPSMS || {};
  window.JPSMS._pathAppMap = {
    '': 'dashboard', '/': 'dashboard', 'index.html': 'dashboard',
    'planning.html': 'planning', 'order_tracker.html': 'planning', 'plan_transfers.html': 'planning', 'npd.html': 'npd', 'analyze.html': 'analyze',
    'raw_material_jobwise.html': 'raw_material', 'dpr.html': 'dpr',
    'dpr_daily_report.html': 'dpr', 'dpr_daily_report_detail.html': 'dpr', 'one_page_report.html': 'dpr', 'std_label_print.html': 'dpr', 'job_summary.html': 'dpr', 'job_active_requests.html': 'dpr',
    'purchase_orders.html': 'purchase', 'purchase_vendors.html': 'purchase',
    'purchase_grn.html': 'purchase', 'billing_barcode.html': 'billing_barcode', 'billing_barcode_master.html': 'billing_barcode', 'masters.html': 'masters',
    'quality.html': 'quality', 'qc_memo.html': 'quality', 'fpa.html': 'quality', 'qc_setup_report.html': 'quality', 'hr.html': 'hr', 'hr_performance.html': 'hr',
    'hr_interview_panel.html': 'hr', 'shifting_reports.html': 'shifting_module',
    'shifting_logs.html': 'shifting_module', 'shifting_summary.html': 'shifting_module',
    'shifting_shift_report.html': 'shifting_module',
    'shifting_manual_entry.html': 'shifting_module',
    'shifting.html': 'shifting_module', 'wip.html': 'wip_internal',
    'reports.html': 'reports', 'users.html': 'users', 'chat_users.html': 'users',
    'notifications.html': 'notifications', 'settings.html': 'settings',
    'packing_settings.html': 'settings', 'packing_masters.html': 'packing', 'joy.html': 'joy_learning',
    'grinding.html': 'grinding', 'assembly.html': 'packing',
    'scanning.html': 'packing', 'scanning_list.html': 'packing', 'scan_station.html': 'packing', 'packing_reports.html': 'packing', 'packing_handover.html': 'packing', 'packing_stock.html': 'packing', 'packing_live.html': 'packing', 'packing_dispatch.html': 'packing',
    'scanning_dashboard.html': 'packing', 'scanner_devices.html': 'packing', 'barcode_printer.html': 'packing',
    'supervisor.html': 'supervisor_app', 'qcsupervisor.html': 'qc_supervisor_app',
    'shifting_supervisor.html': 'shifting_supervisor_app',
    'wip_supervisor.html': 'wip_supervisor_app',
    'activity-monitor.html': 'admin',
    'chat_admin.html': 'admin'
  };

  const _pageName = _path.split('/').pop().split('?')[0] || 'index.html';
  const _appId = window.JPSMS._pathAppMap[_pageName] || window.JPSMS._pathAppMap[_pageName.toLowerCase()] || 'web';

  function _getActivityPayload(action) {
    let user = {};
    try { user = JSON.parse(localStorage.getItem('user') || '{}'); } catch (_e) {}
    // Fallback: supervisor app stores session in jpsmsSession, not 'user'
    if (!user.username) {
      try {
        const sess = JSON.parse(localStorage.getItem('jpsmsSession') || '{}');
        if (sess && sess.username) {
          user = { username: sess.username, role_code: sess.role_code || 'supervisor' };
        }
      } catch (_e) {}
    }
    if (!user.username) return null; // still not logged in — skip

    // Detect device
    const ua = navigator.userAgent || '';
    const device = /mobile|android|iphone|ipad/i.test(ua) ? 'mobile' : 'desktop';

    // Session id (tab-scoped) — use crypto.getRandomValues for unpredictability
    if (!window._jmsSessionId) {
      const _rnd = new Uint32Array(2);
      (window.crypto || window.msCrypto).getRandomValues(_rnd);
      window._jmsSessionId = 'sess_' + Date.now() + '_' + _rnd[0].toString(36) + _rnd[1].toString(36);
    }

    let factoryId = '';
    try {
      factoryId = String(localStorage.getItem('jpsms_selected_factory_id') || '');
      // Also check jpsmsSession for factory id (supervisor app)
      if (!factoryId) {
        const sess = JSON.parse(localStorage.getItem('jpsmsSession') || '{}');
        if (sess.factoryId) factoryId = String(sess.factoryId);
      }
    } catch (_e) {}

    let loginAt = '';
    try { loginAt = String(localStorage.getItem('jpsms_login_at') || ''); } catch (_e) {}

    return {
      username: user.username,
      role_code: user.role_code || '',
      app_id: _appId,
      action: action,
      page: _pageName,
      device_type: device,
      factory_id: factoryId,
      session_id: window._jmsSessionId,
      login_at: loginAt
    };
  }

  function _sendHeartbeat(action) {
    const payload = _getActivityPayload(action || 'heartbeat');
    if (!payload) return;
    fetch('/api/activity/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (res) {
        // Remote "log out from all other devices" signal — drop this session.
        if (res && res.revoked && window.JPSMS && window.JPSMS.auth) {
          try { window.JPSMS.auth.logout(); } catch (_e) {}
        }
      })
      .catch(function () {});
  }

  // Fire immediately on load (action = page_open)
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { _sendHeartbeat('page_open'); });
  } else {
    _sendHeartbeat('page_open');
  }

  // Repeat every 60 seconds — but only while the tab is visible. Shop-floor and office
  // PCs keep tabs open all day; background tabs sent a heartbeat (a DB insert) every
  // minute each (one office PC: 3,859/day). A tab coming back into view reports at
  // once, so the Activity Monitor and the "log out all devices" signal still work.
  var _lastHeartbeatAt = Date.now();
  function _visibleHeartbeat() {
    if (document.hidden) return;
    _lastHeartbeatAt = Date.now();
    _sendHeartbeat('heartbeat');
  }
  setInterval(_visibleHeartbeat, 60000);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && Date.now() - _lastHeartbeatAt >= 60000) _visibleHeartbeat();
  });

  // Best-effort page close
  window.addEventListener('beforeunload', function () { _sendHeartbeat('page_close'); });
}());

// ── Login session check ──────────────────────────────────────────────────────
// A page may remember a user in localStorage from before the login cookie existed
// (or after the cookie expired). Such a browser works only through the legacy
// X-User-Name header, which will stop working once login is required everywhere.
// Ask the server once (then every 5 minutes at most) whether this browser holds a
// valid session; if it definitely does not, clear the remembered user and go to the
// login page once. Network errors or odd answers never log anyone out.
(function () {
  var path = (window.location.pathname || '').toLowerCase();
  if (/login\.html$/.test(path) || path.indexOf('/vendor/') !== -1) return;
  var user = {};
  try { user = JSON.parse(localStorage.getItem('user') || '{}'); } catch (_e) { return; }
  if (!user || !user.username) return;

  var CHECK_KEY = 'jms_session_ok_at';
  var FRESH_MS = 5 * 60 * 1000;
  try {
    var last = Number(sessionStorage.getItem(CHECK_KEY) || 0);
    if (last && Date.now() - last < FRESH_MS) return;
  } catch (_e) { /* sessionStorage unavailable: just check */ }

  fetch('/api/session', { credentials: 'same-origin', cache: 'no-store' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      if (!d || d.ok !== true || typeof d.authenticated !== 'boolean') return;
      var sameUser = d.username && String(d.username).toLowerCase() === String(user.username).toLowerCase();
      if (d.authenticated && sameUser) {
        try { sessionStorage.setItem(CHECK_KEY, String(Date.now())); } catch (_e) { }
        return;
      }
      try { sessionStorage.setItem('jms_login_reason', 'session'); } catch (_e) { }
      // login.html auto-forwards a remembered jpsms_user, so clear it too.
      try { localStorage.removeItem('jpsms_user'); } catch (_e) { }
      if (window.JPSMS && window.JPSMS.auth && typeof window.JPSMS.auth.logout === 'function') {
        window.JPSMS.auth.logout();
      } else {
        try { localStorage.removeItem('user'); localStorage.removeItem('token'); } catch (_e) { }
        window.location.href = '/login.html';
      }
    })
    .catch(function () { /* offline or server busy: try again on the next page */ });
}());

// JMS Chat: floating chat button on every page (PUBLIC/assets/chat-widget.js).
(function () {
  if (typeof document === 'undefined' || !document.querySelector) return;
  if (window.JMS_NO_CHAT) return; // page opted out (e.g. the Supervisor phone app)
  if (window.__jmsChatLoaded || document.querySelector('script[data-jms-chat]')) return;
  var s = document.createElement('script');
  s.src = '/assets/chat-widget.js?v=13';
  s.defer = true;
  s.setAttribute('data-jms-chat', '1');
  (document.head || document.documentElement).appendChild(s);
}());
