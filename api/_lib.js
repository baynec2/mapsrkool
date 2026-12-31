/*
 * api/_lib.js — shared by the functions (Vercel doesn't serve files starting with "_").
 *
 *   loadRates()  the price list: rates saved from the admin page, over the defaults in js/pricing.js
 *   saveRates()  store edited rates (Vercel Blob, private)
 *   isAdmin(req) checks the admin password (ADMIN_PASSWORD, set in the Vercel project)
 *   sendEmail()  one email through Resend
 *   loadShop() / saveShop()  whether we're taking orders (pause switch, open-order limit)
 *   orderStatus()  are new orders allowed right now? (counts open orders in Stripe)
 *
 * Order files (and free orders, which never touch Stripe) live in private Blob storage under orders/<ref>/.
 * Paid orders live in Stripe: each paid checkout holds the amount on the customer's card (manual
 * capture) until the shop accepts (capture) or declines (cancel) it from the admin page.
 * Coupon codes live in Stripe too (api/_coupons.js).
 * PaymentIntent metadata carries the order number, and "shipped" once it's sent.
 */
'use strict';
const crypto = require('crypto');
const LMPrice = require('../js/pricing.js');

const RATES_PATH = 'settings/pricing-rates.json';
const blobReady = () => !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);

let cache = null, cacheAt = 0;
/** { rates (merged), saved (what's stored, or null), updatedAt, storage } */
async function loadRates(fresh) {
  if (!fresh && cache && Date.now() - cacheAt < 30e3) return cache;
  let saved = null, updatedAt = null;
  if (blobReady()) {
    try {
      const { get } = require('@vercel/blob');
      const r = await get(RATES_PATH, { access: 'private', useCache: false });
      if (r && r.statusCode === 200 && r.stream) {
        const doc = JSON.parse(await new Response(r.stream).text());
        saved = doc.rates || null;
        updatedAt = doc.updatedAt || null;
      }
    } catch (e) { console.error('could not read saved rates; using defaults', e && e.message); }
  }
  cache = { rates: LMPrice.mergeRates(saved), saved, updatedAt, storage: blobReady() };
  cacheAt = Date.now();
  return cache;
}

async function saveRates(input) {
  if (!blobReady()) throw Object.assign(new Error('Storage isn’t connected yet, so prices can’t be saved. Connect a Vercel Blob store to the project.'), { status: 503 });
  const rates = {};
  for (const k of Object.keys(LMPrice.DEFAULTS)) {
    const v = Number(input && input[k]);
    if (!Number.isFinite(v) || v < 0 || v > 1e6) throw Object.assign(new Error(`“${k}” must be a number of 0 or more.`), { status: 400 });
    rates[k] = v;
  }
  const doc = { rates, updatedAt: new Date().toISOString() };
  const { put } = require('@vercel/blob');
  await put(RATES_PATH, JSON.stringify(doc, null, 2), { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json' });
  cache = null;
  return loadRates(true);
}

/** True if the request carries the admin password (Authorization: Bearer <password>). */
function isAdmin(req) {
  const want = process.env.ADMIN_PASSWORD;
  if (!want || want.length < 8) return false;
  const h = String((req.headers && (req.headers.authorization || req.headers.Authorization)) || '');
  const got = h.startsWith('Bearer ') ? h.slice(7) : '';
  const a = crypto.createHash('sha256').update(got).digest(), b = crypto.createHash('sha256').update(want).digest();
  return crypto.timingSafeEqual(a, b);
}

async function sendEmail(msg) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY is not set');
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ from: process.env.ORDER_FROM || 'mapsrkool orders <onboarding@resend.dev>' }, msg)),
  });
  if (!r.ok) throw new Error(`resend ${r.status}: ${(await r.text()).slice(0, 300)}`);
}
const ownerAddresses = () => String(process.env.ORDER_TO || '').split(',').map((x) => x.trim()).filter(Boolean);

// mapsrkool.com takes real payments with STRIPE_LIVE_SECRET_KEY (and its webhook's STRIPE_LIVE_WEBHOOK_SECRET);
// test sites and local development keep the sandbox keys, so testing never charges anyone
const liveOn = () => process.env.VERCEL_ENV === 'production' && !!process.env.STRIPE_LIVE_SECRET_KEY;
const stripeKey = () => (liveOn() ? process.env.STRIPE_LIVE_SECRET_KEY : process.env.STRIPE_SECRET_KEY) || '';
const webhookSecret = () => (liveOn() ? process.env.STRIPE_LIVE_WEBHOOK_SECRET : process.env.STRIPE_WEBHOOK_SECRET) || '';
const stripeMode = () => (/^(sk|rk)_live_/.test(stripeKey()) ? 'live' : 'test');
const paymentsReady = () => !!stripeKey();
let stripeClient = null;
function stripe() {
  if (!stripeClient) {
    const Stripe = require('stripe');
    stripeClient = new Stripe(stripeKey());
  }
  return stripeClient;
}
/** For the admin page: does the key work, and is a webhook registered for this site? (cached a minute) */
let checked = null;
async function stripeCheck(host) {
  if (!paymentsReady()) return { ok: false, error: 'No Stripe key' };
  if (checked && Date.now() - checked.at < 60000) return checked.value;
  let value;
  try {
    const list = await stripe().webhookEndpoints.list({ limit: 100 });
    const hook = list.data.find((w) => sameHook(w.url, `https://${host}/api/stripe-webhook`));
    value = { ok: true, hook: hook ? hook.status : null };
  } catch (e) {
    value = { ok: false, error: e.message };
  }
  checked = { at: Date.now(), value };
  return value;
}

// ---------- the webhook, set up from the admin page ----------
// The site registers its own webhook with Stripe and keeps the signing secret in private storage,
// so nobody has to copy secrets between dashboards. A secret in the environment still works too.
const HOOK_EVENTS = ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed'];
const hookPath = () => `settings/stripe-webhook-${stripeMode()}.json`;
let hookCache = null;
async function storedHook() {
  if (!blobReady()) return null;
  if (hookCache && Date.now() - hookCache.at < 60e3) return hookCache.value;
  let value = null;
  try {
    const { get } = require('@vercel/blob');
    const r = await get(hookPath(), { access: 'private', useCache: false });
    if (r && r.statusCode === 200 && r.stream) value = JSON.parse(await new Response(r.stream).text());
  } catch (e) { /* none saved yet */ }
  hookCache = { at: Date.now(), value };
  return value;
}
/** Every signing secret a genuine Stripe event might be signed with. */
async function webhookSecrets() {
  const out = [];
  const h = await storedHook();
  if (h && h.secret) out.push(h.secret);
  const env = webhookSecret();
  if (/^whsec_/.test(env)) out.push(env);
  return out;
}
const sameHook = (a, b) => a.replace(/\/+$/, '').replace('://www.', '://') === b;
async function setupWebhook(host) {
  if (!paymentsReady()) throw Object.assign(new Error('Stripe isn’t connected.'), { status: 503 });
  if (!blobReady()) throw Object.assign(new Error('Storage isn’t connected, so the webhook secret can’t be kept.'), { status: 503 });
  const url = `https://${host}/api/stripe-webhook`;
  const s = stripe();
  // replace any earlier webhook for this site (its secret may not be the one we have)
  const list = await s.webhookEndpoints.list({ limit: 100 });
  for (const w of list.data) if (sameHook(w.url, url)) await s.webhookEndpoints.del(w.id);
  const w = await s.webhookEndpoints.create({ url, description: 'mapsrkool orders', enabled_events: HOOK_EVENTS });
  const { put } = require('@vercel/blob');
  await put(hookPath(), JSON.stringify({ id: w.id, url, secret: w.secret, createdAt: new Date().toISOString() }),
    { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json' });
  hookCache = null; checked = null;
  return { id: w.id, url };
}

// ---------- shop settings: taking orders or not ----------
const SHOP_PATH = 'settings/shop.json';
const SHOP_DEFAULTS = { paused: false, maxOpen: 10, confirmDays: 2, pausedNote: '' };
let shopCache = null, shopAt = 0;
async function loadShop(fresh) {
  if (!fresh && shopCache && Date.now() - shopAt < 30e3) return shopCache;
  let saved = {};
  if (blobReady()) {
    try {
      const { get } = require('@vercel/blob');
      const r = await get(SHOP_PATH, { access: 'private', useCache: false });
      if (r && r.statusCode === 200 && r.stream) saved = JSON.parse(await new Response(r.stream).text()) || {};
    } catch (e) { console.error('could not read shop settings; using defaults', e && e.message); }
  }
  shopCache = cleanShop(Object.assign({}, SHOP_DEFAULTS, saved));
  shopAt = Date.now();
  return shopCache;
}
function cleanShop(x) {
  return {
    paused: !!x.paused,
    maxOpen: Math.max(0, Math.min(1000, Math.round(Number(x.maxOpen) || 0))),
    confirmDays: Math.max(1, Math.min(6, Math.round(Number(x.confirmDays) || 2))),
    pausedNote: String(x.pausedNote || '').slice(0, 300),
    updatedAt: x.updatedAt || null,
  };
}
async function saveShop(input) {
  if (!blobReady()) throw Object.assign(new Error('Storage isn’t connected yet, so this can’t be saved. Connect a Vercel Blob store to the project.'), { status: 503 });
  const doc = cleanShop(Object.assign({}, SHOP_DEFAULTS, input || {}, { updatedAt: new Date().toISOString() }));
  const { put } = require('@vercel/blob');
  await put(SHOP_PATH, JSON.stringify(doc, null, 2), { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json' });
  shopCache = null; openCache = null;
  return loadShop(true);
}

/** Orders still on our plate: held and waiting for a decision, or accepted and not yet shipped. */
const isOpen = (pi) => pi && pi.metadata && pi.metadata.order && (pi.status === 'requires_capture' || (pi.status === 'succeeded' && !pi.metadata.shipped));
let openCache = null, openAt = 0;
async function openOrderCount() {
  if (!paymentsReady()) return 0;
  if (openCache != null && Date.now() - openAt < 60e3) return openCache;
  const since = Math.floor(Date.now() / 1000) - 120 * 86400;
  let n = 0;
  for await (const pi of stripe().paymentIntents.list({ limit: 100, created: { gte: since } })) if (isOpen(pi)) n++;
  openCache = n; openAt = Date.now();
  return n;
}
/** { accepting, reason, confirmDays } — whether the order button should work right now. */
async function orderStatus() {
  const shop = await loadShop();
  const closed = (why) => ({ accepting: false, reason: shop.pausedNote || why, confirmDays: shop.confirmDays });
  if (shop.paused) return closed('We’re not taking new orders right now. You can still download the files and make it yourself.');
  if (shop.maxOpen > 0) {
    let n = 0;
    try { n = await openOrderCount(); } catch (e) { console.error('could not count open orders', e && e.message); }
    if (n >= shop.maxOpen) return closed('We’re fully booked right now. Check back in a few days, or download the files and make it yourself.');
  }
  return { accepting: true, reason: '', confirmDays: shop.confirmDays };
}
const forgetOpenCount = () => { openCache = null; };

const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- order files (private Blob storage) ----------
// Every order keeps its design under orders/<ref>/:
//   order.json     who and what (paid orders: their status lives in Stripe)
//   gift.json      the same for a free order, plus its status ("making" or "given")
//   settings.json  the design's settings, to rebuild it in the map maker
//   preview.png    a picture of it
//   design.zip     the full download (3MF, STLs, PDFs, SVGs), uploaded straight from the browser,
//                  since it's often bigger than a function will take
const ORDER_FILES = { 'design.zip': 'application/zip', 'preview.png': 'image/png', 'settings.json': 'application/json' };
const MAX_ZIP = 500 * 1024 * 1024;
const isRef = (ref) => /^MK-[0-9A-F]{8}$/.test(String(ref || ''));
const orderPath = (ref, name) => `orders/${ref}/${name}`;

const recordName = (kind) => (kind === 'gift' ? 'gift.json' : 'order.json');
async function readOrder(ref, kind) {
  if (!blobReady() || !isRef(ref)) return null;
  try {
    const { get } = require('@vercel/blob');
    const r = await get(orderPath(ref, recordName(kind)), { access: 'private', useCache: false });
    return r && r.statusCode === 200 && r.stream ? JSON.parse(await new Response(r.stream).text()) : null;
  } catch (e) { return null; }
}
async function writeOrder(rec) {
  const { put } = require('@vercel/blob');
  await put(orderPath(rec.ref, recordName(rec.kind)), JSON.stringify(rec, null, 2), { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json' });
}
async function putOrderFile(ref, name, body) {
  const { put } = require('@vercel/blob');
  await put(orderPath(ref, name), body, { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: ORDER_FILES[name] });
}
/** Map of ref -> { files: [names], size of design.zip } for every order with something stored. */
async function listOrderFiles() {
  const out = new Map();
  if (!blobReady()) return out;
  const { list } = require('@vercel/blob');
  let cursor;
  do {
    const page = await list({ prefix: 'orders/', limit: 1000, cursor });
    for (const b of page.blobs) {
      const m = /^orders\/(MK-[0-9A-F]{8})\/([\w.-]+)$/.exec(b.pathname);
      if (!m) continue;
      const o = out.get(m[1]) || { files: [], zipBytes: 0 };
      o.files.push(m[2]);
      if (m[2] === 'design.zip') o.zipBytes = b.size;
      out.set(m[1], o);
    }
    cursor = page.hasMore ? page.cursor : null;
  } while (cursor);
  return out;
}
/** A one-time upload link for the browser to send the design ZIP to (no overwriting what's there). */
async function zipUploadUrl(ref) {
  const { issueSignedToken, presignUrl, parseStoreIdFromDelegationToken } = require('@vercel/blob');
  const pathname = orderPath(ref, 'design.zip');
  const tok = await issueSignedToken({ pathname, operations: ['put'], validUntil: Date.now() + 30 * 60e3, maximumSizeInBytes: MAX_ZIP });
  const { presignedUrl } = await presignUrl(tok, { operation: 'put', pathname, access: 'private', allowOverwrite: false, addRandomSuffix: false });
  return {
    url: presignedUrl,
    headers: { 'x-vercel-blob-access': 'private', 'x-api-version': '13', 'x-vercel-blob-store-id': parseStoreIdFromDelegationToken(tok.delegationToken), 'x-content-type': ORDER_FILES['design.zip'] },
  };
}
/** A short-lived download link for one of an order's files. */
async function orderFileUrl(ref, name) {
  const { issueSignedToken, presignUrl } = require('@vercel/blob');
  const pathname = orderPath(ref, name);
  const tok = await issueSignedToken({ pathname, operations: ['get'], validUntil: Date.now() + 10 * 60e3 });
  return (await presignUrl(tok, { operation: 'get', pathname, access: 'private', useCache: false })).presignedUrl;
}
async function deleteOrderFiles(ref) {
  const { list, del } = require('@vercel/blob');
  const page = await list({ prefix: `orders/${ref}/`, limit: 100 });
  if (page.blobs.length) await del(page.blobs.map((b) => b.url));
}

module.exports = { LMPrice, loadRates, saveRates, isAdmin, sendEmail, ownerAddresses, paymentsReady, stripe, esc, loadShop, saveShop, orderStatus, isOpen, forgetOpenCount, stripeMode, stripeCheck, webhookSecret, webhookSecrets, setupWebhook,
  blobReady, ORDER_FILES, isRef, readOrder, writeOrder, putOrderFile, listOrderFiles, zipUploadUrl, orderFileUrl, deleteOrderFiles };
