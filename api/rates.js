/*
 * api/rates.js — the price list, for the admin page. Needs the admin password.
 *   GET  → { rates, saved, defaults, updatedAt, storage, payments, email }
 *   PUT  { rates } → saves them (Vercel Blob) and returns the same as GET
 */
'use strict';
const { LMPrice, loadRates, saveRates, isAdmin, paymentsReady, stripeMode, stripeCheck, webhookSecrets, setupWebhook } = require('./_lib');

let host = 'mapsrkool.com';
const view = async (r) => ({
  rates: r.rates, saved: r.saved, defaults: LMPrice.DEFAULTS, updatedAt: r.updatedAt, storage: r.storage,
  payments: paymentsReady(), stripeMode: stripeMode(), stripe: await stripeCheck(host), webhook: (await webhookSecrets()).length > 0,
  email: !!(process.env.RESEND_API_KEY && process.env.ORDER_TO),
});

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD.length < 8) {
    return res.status(503).json({ error: 'The admin page isn’t set up yet: add an ADMIN_PASSWORD (8+ characters) to the Vercel project.' });
  }
  if (!isAdmin(req)) return res.status(401).json({ error: 'Wrong password.' });
  host = String(req.headers['x-forwarded-host'] || req.headers.host || host);
  try {
    if (req.method === 'GET') return res.status(200).json(await view(await loadRates(true)));
    if (req.method === 'PUT') {
      let b = req.body;
      if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
      return res.status(200).json(await view(await saveRates(b && b.rates)));
    }
    if (req.method === 'POST') { // { action: 'setupWebhook' }: register this site's webhook with Stripe
      let b = req.body;
      if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
      if (!b || b.action !== 'setupWebhook') return res.status(400).json({ error: 'Unknown action.' });
      if (process.env.VERCEL_ENV !== 'production') return res.status(400).json({ error: 'Set up the webhook from the live site (mapsrkool.com/admin): Stripe can’t reach test sites.' });
      await setupWebhook(host);
      return res.status(200).json(await view(await loadRates(true)));
    }
    res.setHeader('Allow', 'GET, PUT, POST');
    return res.status(405).json({ error: 'Use GET or PUT.' });
  } catch (e) {
    console.error('rates', e);
    return res.status(e.status || 500).json({ error: e.status ? e.message : e.type && /Stripe/.test(e.type) ? `Stripe: ${e.message}` : 'Something went wrong saving the prices.' });
  }
};
