/* JMS passkeys (WebAuthn / FIDO2) — browser side. No CDN, no dependencies.
 *
 * window.JMSPasskey:
 *   available()            -> Promise<boolean>  this page can use passkeys (secure page,
 *                             browser support, and the server says enabled)
 *   login({ username, geo, requestedApp }) -> Promise<{ user, factories }>  (stores the
 *                             login like JPSMS.auth.login; the server sets jms_session)
 *   register(password, name) -> Promise<passkey>
 *   list() / rename(id, name) / remove(id)
 *
 * Plain-HTTP factory servers (LAN IPs) are not a secure context and the server answers
 * enabled:false there, so the passkey buttons simply stay hidden.
 */
(function () {
    'use strict';

    function toB64url(buffer) {
        const bytes = new Uint8Array(buffer);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    function fromB64url(value) {
        const b64 = String(value).replace(/-/g, '+').replace(/_/g, '/');
        const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes.buffer;
    }

    function browserSupports() {
        return Boolean(
            window.isSecureContext &&
            window.PublicKeyCredential &&
            navigator.credentials &&
            typeof navigator.credentials.create === 'function' &&
            typeof navigator.credentials.get === 'function'
        );
    }

    async function api(method, url, body) {
        const res = await fetch(url, {
            method,
            credentials: 'same-origin',
            cache: 'no-store',
            headers: body ? { 'Content-Type': 'application/json' } : {},
            body: body ? JSON.stringify(body) : undefined
        });
        let data = null;
        try { data = await res.json(); } catch (_e) { data = null; }
        if (!res.ok || !data || data.ok === false) {
            const err = new Error((data && data.error) || ('Request failed (' + res.status + ')'));
            err.status = res.status;
            err.data = data;
            throw err;
        }
        return data;
    }

    // ---- JSON <-> WebAuthn objects ----

    function creationOptionsFromJSON(o) {
        return Object.assign({}, o, {
            challenge: fromB64url(o.challenge),
            user: Object.assign({}, o.user, { id: fromB64url(o.user.id) }),
            excludeCredentials: (o.excludeCredentials || []).map(function (c) {
                return Object.assign({}, c, { id: fromB64url(c.id) });
            })
        });
    }

    function requestOptionsFromJSON(o) {
        const out = Object.assign({}, o, { challenge: fromB64url(o.challenge) });
        if (o.allowCredentials && o.allowCredentials.length) {
            out.allowCredentials = o.allowCredentials.map(function (c) {
                return Object.assign({}, c, { id: fromB64url(c.id) });
            });
        } else {
            delete out.allowCredentials; // usernameless: let the browser list this site's passkeys
        }
        return out;
    }

    function extensionResults(cred) {
        try { return cred.getClientExtensionResults ? cred.getClientExtensionResults() : {}; } catch (_e) { return {}; }
    }

    function registrationToJSON(cred) {
        const r = cred.response;
        let transports = [];
        try { transports = typeof r.getTransports === 'function' ? r.getTransports() : []; } catch (_e) { transports = []; }
        return {
            id: cred.id,
            rawId: toB64url(cred.rawId),
            type: cred.type,
            authenticatorAttachment: cred.authenticatorAttachment || undefined,
            clientExtensionResults: extensionResults(cred),
            response: {
                clientDataJSON: toB64url(r.clientDataJSON),
                attestationObject: toB64url(r.attestationObject),
                transports: transports
            }
        };
    }

    function assertionToJSON(cred) {
        const r = cred.response;
        return {
            id: cred.id,
            rawId: toB64url(cred.rawId),
            type: cred.type,
            authenticatorAttachment: cred.authenticatorAttachment || undefined,
            clientExtensionResults: extensionResults(cred),
            response: {
                clientDataJSON: toB64url(r.clientDataJSON),
                authenticatorData: toB64url(r.authenticatorData),
                signature: toB64url(r.signature),
                userHandle: r.userHandle ? toB64url(r.userHandle) : undefined
            }
        };
    }

    function friendlyError(err) {
        const name = err && err.name;
        if (name === 'NotAllowedError' || name === 'AbortError') return new Error('Passkey request was cancelled or timed out.');
        if (name === 'InvalidStateError') return new Error('This device already has a passkey for your account.');
        if (name === 'SecurityError') return new Error('Passkeys are not available on this server address.');
        if (name === 'NotSupportedError') return new Error('This device does not support passkeys.');
        return err instanceof Error ? err : new Error('Passkey request failed.');
    }

    // ---- public API ----

    let statusPromise = null;
    function available() {
        if (!browserSupports()) return Promise.resolve(false);
        if (!statusPromise) {
            statusPromise = fetch('/api/passkey-login/status', { credentials: 'same-origin', cache: 'no-store' })
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (d) { return Boolean(d && d.ok && d.enabled); })
                .catch(function () { return false; });
        }
        return statusPromise;
    }

    // Same storage as JPSMS.auth.login (assets/app.js), so every page sees the login.
    function storeLogin(res) {
        localStorage.setItem('token', 'dummy-token-for-now');
        localStorage.setItem('user', JSON.stringify(res.data));
        localStorage.setItem('jpsms_login_at', String(Date.now()));
        localStorage.setItem('jpsms_allowed_factories', JSON.stringify(res.factories || []));
        localStorage.setItem('jpsms_can_all_factories', res.can_select_all_factories ? 'true' : 'false');
    }

    async function login(opts) {
        opts = opts || {};
        if (!browserSupports()) throw new Error('This browser or page cannot use passkeys.');
        const start = await api('POST', '/api/passkey-login/options', { username: opts.username || '' });
        let cred;
        try {
            cred = await navigator.credentials.get({ publicKey: requestOptionsFromJSON(start.options) });
        } catch (err) {
            throw friendlyError(err);
        }
        if (!cred) throw new Error('No passkey was selected.');
        const payload = { response: assertionToJSON(cred) };
        if (opts.requestedApp) payload.requested_app = opts.requestedApp;
        const geo = opts.geo;
        if (geo && Number.isFinite(geo.lat) && Number.isFinite(geo.lng)) {
            payload.geo_lat = geo.lat;
            payload.geo_lng = geo.lng;
            if (Number.isFinite(geo.acc) && geo.acc >= 0) payload.geo_acc = geo.acc;
        }
        const res = await api('POST', '/api/passkey-login/verify', payload);
        storeLogin(res);
        return { user: res.data, factories: res.factories || [] };
    }

    async function register(password, name) {
        if (!browserSupports()) throw new Error('This browser or page cannot use passkeys.');
        const start = await api('POST', '/api/passkeys/register/options', { password: password });
        let cred;
        try {
            cred = await navigator.credentials.create({ publicKey: creationOptionsFromJSON(start.options) });
        } catch (err) {
            throw friendlyError(err);
        }
        if (!cred) throw new Error('No passkey was created.');
        const done = await api('POST', '/api/passkeys/register/verify', {
            response: registrationToJSON(cred),
            name: name || start.suggestedName || ''
        });
        return done.passkey;
    }

    function list() { return api('GET', '/api/passkeys'); }
    function rename(id, name) { return api('PATCH', '/api/passkeys/' + encodeURIComponent(id), { name: name }); }
    function remove(id) { return api('DELETE', '/api/passkeys/' + encodeURIComponent(id)); }

    window.JMSPasskey = {
        browserSupports: browserSupports,
        available: available,
        login: login,
        register: register,
        list: list,
        rename: rename,
        remove: remove,
        adminList: function (username) { return api('GET', '/api/passkeys/admin/users/' + encodeURIComponent(username)); },
        adminRemove: function (id) { return api('DELETE', '/api/passkeys/admin/' + encodeURIComponent(id)); },
        adminRemoveAll: function (username) { return api('DELETE', '/api/passkeys/admin/users/' + encodeURIComponent(username)); },
        _b64: { toB64url: toB64url, fromB64url: fromB64url }
    };
}());
