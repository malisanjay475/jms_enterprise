'use strict';

/**
 * PDF Tools (PUBLIC/pdf_tools.html). Every tool runs in the browser; this route is only the
 * fallback for Protect PDF when the page is opened over plain http (a factory LOCAL server
 * by IP), where browsers switch off Web Crypto and pdf-lib cannot encrypt.
 *
 * POST /api/pdf-tools/protect
 *   body                application/pdf (the unencrypted file, max 60 MB)
 *   X-Pdf-Password      base64(UTF-8) password to open
 *   X-Pdf-Permissions   base64(JSON) pdf-lib permissions { printing, copying, modifying, ... }
 *   -> the AES-256 encrypted PDF. Nothing is stored.
 */
const express = require('express');

const MAX = '60mb';
const fromB64 = (v) => (typeof v === 'string' ? Buffer.from(v, 'base64').toString('utf8') : '');

function registerPdfToolsRoutes(app) {
  app.post('/api/pdf-tools/protect', express.raw({ type: 'application/pdf', limit: MAX }), async (req, res) => {
    try {
      if (!req.auth && !req.get('x-user-name')) return res.status(401).json({ ok: false, error: 'Please log in again.' });
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (body.length < 8 || body.subarray(0, 5).toString() !== '%PDF-') {
        return res.status(400).json({ ok: false, error: 'Send the PDF as the request body (Content-Type: application/pdf).' });
      }
      const password = fromB64(req.get('x-pdf-password'));
      if (password.length < 4 || password.length > 128) return res.status(400).json({ ok: false, error: 'Password must be 4-128 characters.' });
      let permissions = {};
      try { permissions = JSON.parse(fromB64(req.get('x-pdf-permissions')) || '{}') || {}; } catch (_) { permissions = {}; }
      const allowed = ['printing', 'modifying', 'copying', 'annotating', 'fillingForms', 'contentAccessibility', 'documentAssembly'];
      const perms = {};
      for (const k of allowed) if (k in permissions) perms[k] = k === 'printing' ? (permissions[k] ? 'highResolution' : false) : Boolean(permissions[k]);

      const { PDFDocument } = require('@cantoo/pdf-lib');
      const doc = await PDFDocument.load(body, { updateMetadata: false });
      const ownerPassword = require('crypto').randomBytes(18).toString('hex');
      await doc.encrypt({ userPassword: password, ownerPassword, permissions: perms });
      const out = await doc.save({ useObjectStreams: false });
      res.set('Content-Type', 'application/pdf');
      res.set('Cache-Control', 'no-store');
      return res.send(Buffer.from(out));
    } catch (err) {
      const tooBig = err && err.type === 'entity.too.large';
      return res.status(tooBig ? 413 : 500).json({ ok: false, error: tooBig ? 'File is bigger than 60 MB.' : String(err && err.message || err) });
    }
  });
}

module.exports = { registerPdfToolsRoutes };
