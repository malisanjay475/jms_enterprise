'use strict';

/**
 * GET /api/smartops/open - open Smart Ops from the JMS OCean menu, already signed in.
 *
 *   Main server only; needs the "Open Smart Ops" right (User Management).
 *   We ask Smart Ops, server to server with the account the ERP masters sync uses, for a
 *   one-time ticket for this JMS user, then send the browser to Smart Ops with it. The
 *   ticket sits after the #, so it never reaches a server log. No password is shared:
 *   Smart Ops decides which of its users a JMS user is (its User Management).
 *   Without a ticket the person still lands on the Smart Ops sign-in page, with the reason.
 */

const { hasRight } = require('../access/accessEngine');
const smartops = require('../erpMasters/smartopsSync');

const RIGHT = 'smartops.open';
const DEFAULT_URL = 'https://smartops.jmsocean.cloud';
const TICKET_TIMEOUT_MS = 10 * 1000; // a person is waiting on a blank tab

const plain = (res, status, text) => res.status(status).type('text/plain').send(text);

function registerSmartopsRoutes(app, { isMainServer = () => true, client = smartops } = {}) {
  app.get('/api/smartops/open', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!isMainServer()) return plain(res, 404, 'Smart Ops opens from the main server only.');
    if (!req.auth || !req.auth.username) return res.redirect(302, '/login.html');
    const user = { id: req.auth.id, username: req.auth.username, role_code: req.auth.role, permissions: req.auth.permissions };
    if (!hasRight(user, RIGHT)) return plain(res, 403, 'You do not have access to Smart Ops. Ask your JMS OCean admin.');

    const home = client.baseUrl() || DEFAULT_URL;
    let hash = 'jms_error=unavailable';
    if (client.isConfigured()) {
      try {
        const { ticket } = await client.smartopsRequest('/api/auth/jms/ticket', {
          body: { jms_username: user.username }, timeoutMs: TICKET_TIMEOUT_MS
        });
        if (ticket) hash = `jms=${encodeURIComponent(ticket)}`;
      } catch (err) {
        if (err.code === 'NOT_LINKED') hash = 'jms_error=not_linked';
        else console.warn('[smartops-open]', err.message);
      }
    }
    return res.redirect(302, `${home}/#${hash}`);
  });
}

module.exports = { registerSmartopsRoutes, RIGHT };
