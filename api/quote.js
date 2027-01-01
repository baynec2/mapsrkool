/*
 * api/quote.js — the live price for a design.
 *   POST { settings (the map maker's build settings), coupon (optional code) } → { ok, lines, made, shipping, total, days, payments, storage,
 *        accepting (are we taking orders), reason (why not), confirmDays,
 *        and with a code: discount and coupon: { code, percent }, or couponError (why it doesn't work here;
 *        couponWrongMap: true if it would on a different design);
 *        couponLimits: { types, woods, maxIn, maxLayers, noPrinted } for either, so the maker can grey out the rest) }
 */
'use strict';
const { LMPrice, loadRates, paymentsReady, orderStatus, blobReady } = require('./_lib');
const { cleanCode, findCoupon, limitsOf } = require('./_coupons');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Use POST.' }); }
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  const { rates } = await loadRates();
  let q = LMPrice.quote(b && b.settings, rates), couponError;
  if (q.ok && b && cleanCode(b.coupon)) {
    if (!paymentsReady()) couponError = 'Coupon codes can’t be used right now.';
    else {
      try {
        const c = await findCoupon(b.coupon, b.settings);
        q = Object.assign(LMPrice.applyCoupon(q, c), { couponLimits: limitsOf(c) });
      } catch (e) {
        if (!e.coupon) console.error('coupon check', e && e.message);
        q.couponWrongMap = !!e.wrongMap;
        q.couponLimits = e.limits;
        couponError = e.coupon ? e.message : 'We couldn’t check that coupon code right now. Please try again.';
      }
    }
    if (couponError) q.couponError = couponError;
  }
  delete q.cost; // what it costs us stays private
  res.setHeader('Cache-Control', 'no-store');
  let open = { accepting: true, reason: '', confirmDays: 2 };
  try { open = await orderStatus(); } catch (e) { console.error('order status', e && e.message); }
  return res.status(200).json(Object.assign(q, { payments: paymentsReady(), storage: blobReady() }, open));
};
