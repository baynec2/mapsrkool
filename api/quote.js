/*
 * api/quote.js — the live price for a design.
 *   POST { settings } (the map maker's build settings) → { ok, lines, made, shipping, total, days, payments, storage,
 *        accepting (are we taking orders), reason (why not), confirmDays }
 */
'use strict';
const { LMPrice, loadRates, paymentsReady, orderStatus, blobReady } = require('./_lib');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Use POST.' }); }
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  const { rates } = await loadRates();
  const q = LMPrice.quote(b && b.settings, rates);
  delete q.cost; // what it costs us stays private
  res.setHeader('Cache-Control', 'no-store');
  let open = { accepting: true, reason: '', confirmDays: 2 };
  try { open = await orderStatus(); } catch (e) { console.error('order status', e && e.message); }
  return res.status(200).json(Object.assign(q, { payments: paymentsReady(), storage: blobReady() }, open));
};
