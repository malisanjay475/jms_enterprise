'use strict';

// Temporary demo: "Order vs Sales" chart (order box vs dispatch box, order value vs
// sales value) with sample numbers the viewer can change. Superadmin only.
//
// The page lives here, outside PUBLIC/, so express.static can never serve it. The
// route below checks the login session cookie on the server before sending it.
// To remove the demo: delete this folder, its two lines in registerRoutes.js and the
// 'order_sales_demo' menu item in PUBLIC/assets/app.js.

const { createAuthMiddleware, isSuperadmin } = require('../../app/auth');

const PAGE_FILE_NAME = 'orderSalesChart.html';

// Same rule as the menu (isSuperadminUser in PUBLIC/assets/app.js): the Superadmin
// role, or the seed 'superadmin' account, whose role is Admin. Both come from the
// verified session, not from anything the browser sends.
function canView(auth) {
  return isSuperadmin(auth) || String(auth?.username || '').toLowerCase() === 'superadmin';
}

function registerOrderSalesDemoRoutes(app, pool) {
  const auth = createAuthMiddleware(pool);

  app.get('/order-sales-chart', auth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.auth) return res.redirect(302, '/login.html');
    if (!canView(req.auth)) {
      return res
        .status(403)
        .type('html')
        .send('<!DOCTYPE html><meta charset="utf-8"><title>Not allowed</title>'
          + '<p style="font-family:sans-serif;padding:24px">This page is for Superadmin only. '
          + '<a href="/">Back to JMS</a></p>');
    }
    // root + relative name: send() only checks the file name for dot-folders, not
    // the folder the server runs from.
    return res.sendFile(PAGE_FILE_NAME, { root: __dirname });
  });
}

module.exports = { registerOrderSalesDemoRoutes };
