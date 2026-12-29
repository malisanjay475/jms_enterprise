'use strict';

/**
 * KRA online: /api/kra/* behind PUBLIC/kra.html. MAIN only: on a factory LOCAL server the
 * API answers 409 so nobody fills KRA into a copy that does not sync back.
 * See kraCore.js for the data model and kraService.js for the rules.
 */

const C = require('./kraCore');
const { createKraService, HttpError } = require('./kraService');
const { buildWorkbook } = require('./kraExcel');
const worker = require('./kraWorker');
const notify = require('./kraNotify');
const { sendServerError } = require('../../app/httpErrors');

function registerKraRoutes(app, pool) {
  const S = createKraService(pool);
  let readyP = null;
  const ready = () => {
    if (!readyP) readyP = C.ensureSchema(pool).catch((err) => { readyP = null; throw err; });
    return readyP;
  };
  if (!notify.isLocal()) {
    setTimeout(() => ready().catch((err) => console.warn('[kra] schema:', err.message)), 15000).unref?.();
    worker.start(pool);
  }

  async function actorOf(req) {
    if (notify.isLocal()) throw new HttpError(409, 'KRA works on the main JMS server. Open JMS from the main address to fill your KRA.');
    const username = req.auth && req.auth.username;
    if (!username) throw new HttpError(401, 'Please sign in again');
    await ready();
    const a = await S.loadActor(username);
    if (!a) throw new HttpError(401, 'Please sign in again');
    return a;
  }

  const wrap = (fn) => async (req, res) => {
    try {
      const a = await actorOf(req);
      const out = await fn(a, req, res);
      if (out !== undefined && !res.headersSent) res.json({ ok: true, data: out });
    } catch (err) {
      if (err instanceof HttpError) return res.status(err.status).json({ ok: false, error: err.message });
      sendServerError(res, err);
    }
  };
  const B = (req) => req.body || {};
  // Query values are always plain strings: ?a=1&a=2 (an array) or a[x]=1 (an object) keeps only the first string.
  const Q = (req) => {
    const out = {};
    for (const [k, v] of Object.entries(req.query || {})) {
      const one = Array.isArray(v) ? v[0] : v;
      if (typeof one === 'string') out[k] = one;
    }
    return out;
  };

  app.get('/api/kra/me', wrap((a) => S.me(a)));
  app.get('/api/kra/people', wrap((a) => {
    if (!(a.rights.manage || a.rights.view_all)) throw new HttpError(403, 'Only KRA managers can see this');
    return S.people();
  }));

  // employee
  app.get('/api/kra/my', wrap((a, req) => S.my(a, Q(req))));
  app.put('/api/kra/my/entries', wrap((a, req) => S.saveDraft(a, B(req))));
  app.post('/api/kra/my/submit', wrap((a, req) => S.submit(a, B(req))));
  app.post('/api/kra/my/files', wrap((a, req) => S.addFile(a, B(req))));
  app.delete('/api/kra/files/:id', wrap((a, req) => S.removeFile(a, req.params.id)));
  app.get('/api/kra/files/:id', wrap(async (a, req, res) => {
    const f = await S.getFile(a, req.params.id);
    const safe = f.file_name.replace(/["\\]/g, '_');
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Content-Disposition', `${/^image\/|^application\/pdf$/.test(f.mime) ? 'inline' : 'attachment'}; filename="${safe}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
    res.send(f.content);
  }));

  // month sheet + report
  app.get('/api/kra/month', wrap((a, req) => S.monthSheet(a, Q(req))));
  app.get('/api/kra/report/excel', wrap(async (a, req, res) => {
    const sheet = await S.monthSheet(a, Q(req));
    const buf = await buildWorkbook(sheet);
    const who = String(sheet.assignment.full_name || sheet.assignment.username).replace(/[^\w.-]+/g, '_');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="KRA_${who}_${sheet.month}.xlsx"`);
    res.send(Buffer.from(buf));
  }));

  // reviewer / approver
  app.get('/api/kra/review/queue', wrap((a) => S.reviewQueue(a)));
  app.post('/api/kra/review/entries', wrap((a, req) => S.reviewEntries(a, B(req))));
  app.get('/api/kra/review/behaviour', wrap((a, req) => S.behaviourGet(a, Q(req))));
  app.put('/api/kra/review/behaviour', wrap((a, req) => S.behaviourSave(a, B(req))));
  app.post('/api/kra/month/review', wrap((a, req) => S.monthAction(a, B(req), 'review')));
  app.post('/api/kra/month/approve', wrap((a, req) => S.monthAction(a, B(req), 'approve')));
  app.post('/api/kra/month/reopen', wrap((a, req) => S.monthAction(a, B(req), 'reopen')));
  app.post('/api/kra/review/late-fill', wrap((a, req) => S.allowLateFill(a, B(req))));
  app.get('/api/kra/team', wrap((a, req) => S.team(a, Q(req))));

  // KRA manager
  app.get('/api/kra/templates', wrap((a) => S.templates(a)));
  app.post('/api/kra/templates/seed-it', wrap((a) => S.seedItTemplates(a)));
  app.get('/api/kra/templates/:id', wrap((a, req) => S.templateGet(a, req.params.id)));
  app.post('/api/kra/templates', wrap((a, req) => S.templateSave(a, B(req), null)));
  app.put('/api/kra/templates/:id', wrap((a, req) => S.templateSave(a, B(req), req.params.id)));
  app.post('/api/kra/templates/:id/activate', wrap((a, req) => S.templateActivate(a, req.params.id)));
  app.post('/api/kra/templates/:id/new-version', wrap((a, req) => S.templateNewVersion(a, req.params.id)));
  app.delete('/api/kra/templates/:id', wrap((a, req) => S.templateDelete(a, req.params.id)));
  app.get('/api/kra/assignments', wrap((a) => S.assignments(a)));
  app.post('/api/kra/assignments', wrap((a, req) => S.assign(a, B(req))));
  app.post('/api/kra/assignments/:id/end', wrap((a, req) => S.endAssignment(a, req.params.id, B(req))));
}

module.exports = { registerKraRoutes };
