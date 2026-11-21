/**
 * FoxForge CRM routes — customers, deals, CEO dashboard, key linkage.
 * Same guard stack as admin: per-IP rate budget → JWT → uniform errors.
 * Field whitelists live in services/crm.js; this layer only wires HTTP.
 */
import express from 'express';
import { requireJWT } from '../middleware/index.js';
import { ipOf } from '../services/ratelimit.js';
import { createCrmService } from '../services/crm.js';
import { platformMetrics } from '../services/metrics.js';

export function crmRoutes({ config, db, audit, rateAdmin }) {
  const r = express.Router();
  const crm = createCrmService(db, audit);

  r.use((req, res, next) => {
    const chk = rateAdmin.check(`crm:${ipOf(req)}`);
    if (!chk.ok) {
      res.setHeader('Retry-After', String(chk.retryAfterSec));
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    next();
  });
  r.use(requireJWT(config));

  const json = (limit = '16kb') => express.json({ limit });

  // ── customers ────────────────────────────────────────────────
  r.get('/customers', (req, res, next) => {
    try {
      res.json(crm.listCustomers({ q: req.query.q, status: req.query.status, limit: req.query.limit }));
    } catch (e) { next(e); }
  });

  r.post('/customers', json('8kb'), (req, res, next) => {
    try { res.json({ customer: crm.createCustomer(req.body || {}).customer }); } catch (e) { next(e); }
  });

  r.get('/customers/:id', (req, res, next) => {
    try { res.json(crm.getCustomer(req.params.id)); } catch (e) { next(e); }
  });

  r.patch('/customers/:id', json('8kb'), (req, res, next) => {
    try { res.json(crm.updateCustomer(req.params.id, req.body || {})); } catch (e) { next(e); }
  });

  r.delete('/customers/:id', (req, res, next) => {
    try { res.json(crm.deleteCustomer(req.params.id)); } catch (e) { next(e); }
  });

  // ── deals ────────────────────────────────────────────────────
  r.post('/customers/:id/deals', json('4kb'), (req, res, next) => {
    try { res.json(crm.createDeal(req.params.id, req.body || {})); } catch (e) { next(e); }
  });

  r.patch('/deals/:id', json('4kb'), (req, res, next) => {
    try { res.json(crm.updateDeal(req.params.id, req.body || {})); } catch (e) { next(e); }
  });

  // ── key ↔ customer linkage ───────────────────────────────────
  r.patch('/keys/:id/customer', json('4kb'), (req, res, next) => {
    try { res.json(crm.linkKeyToCustomer(req.params.id, req.body?.customerId)); } catch (e) { next(e); }
  });

  // ── CEO dashboard ────────────────────────────────────────────
  r.get('/ceo', (req, res, next) => {
    try {
      res.json(crm.ceoSnapshot(platformMetrics(db, config), config.mode));
    } catch (e) { next(e); }
  });

  return r;
}
