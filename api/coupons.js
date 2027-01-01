/*
 * api/coupons.js — coupon codes, for the admin page. Needs the admin password.
 *   GET                                           → { coupons: [{ id, code, percent, types, woods, maxIn, maxLayers, noPrinted, noShip, note, cardText, status, batch, created }] }
 *   POST { action: 'make', count, percent, types, woods?, maxIn?, maxLayers?, noPrinted?, noShip, note, cardText? }  → { made: [codes], error? }: new single-use codes
 *   POST { action: 'off', id }                    → { ok }: stop an unused code from working
 *   POST { action: 'printed', batch, noPrinted }  → { ok }: block or allow 3D-printed parts in wooden maps, for a batch's unused codes
 */
'use strict';
const { isAdmin, paymentsReady } = require('./_lib');
const { listCoupons, makeCoupons, turnOff, setNoPrinted } = require('./_coupons');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD.length < 8) return res.status(503).json({ error: 'Add an ADMIN_PASSWORD (8+ characters) to the Vercel project first.' });
  if (!isAdmin(req)) return res.status(401).json({ error: 'Wrong password.' });
  if (!paymentsReady()) return res.status(503).json({ error: 'Coupon codes need Stripe, which isn’t connected.' });
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  try {
    if (req.method === 'GET') return res.status(200).json({ coupons: await listCoupons() });
    if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return res.status(405).json({ error: 'Use GET or POST.' }); }
    if (b && b.action === 'make') return res.status(200).json(await makeCoupons(b));
    if (b && b.action === 'off') { await turnOff(b.id); return res.status(200).json({ ok: true }); }
    if (b && b.action === 'printed') { await setNoPrinted(String(b.batch || ''), b.noPrinted === true); return res.status(200).json({ ok: true }); }
    return res.status(400).json({ error: 'Unknown action.' });
  } catch (e) {
    console.error('coupons', e && e.message);
    if (e.status) return res.status(e.status).json({ error: e.message });
    if (/^Stripe/.test(e.type || '')) return res.status(502).json({ error: `Stripe: ${e.message}` });
    return res.status(500).json({ error: 'Something went wrong with the coupon codes.' });
  }
};
