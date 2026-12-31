/*
 * api/orders.js — the admin's order book. Needs the admin password.
 *
 *   GET                              → { orders, shop, open, payments, storage }
 *   GET ?file=<ref>&name=design.zip  → { url }: a 10-minute download link (also preview.png, settings.json)
 *   POST { action: 'accept', id }    take the held payment (we're making it)
 *   POST { action: 'decline', id, message? }  release the hold; the customer pays nothing
 *   POST { action: 'shipped', id, tracking? } mark it sent (frees a place under the open-order limit)
 *   POST { action: 'given' | 'making' | 'delete', ref }  a free order: done, back to the list, or gone
 *   PUT  { shop: { paused, maxOpen, confirmDays, pausedNote } }  taking orders or not
 *
 * id is the Stripe PaymentIntent. Paid orders are read from Stripe; free orders, and every order's
 * files, from private storage (orders/<ref>/). Customers are emailed when a paid order is accepted,
 * declined or shipped; free orders email nobody.
 */
'use strict';
const { isAdmin, paymentsReady, stripe, sendEmail, ownerAddresses, esc, loadShop, saveShop, isOpen, forgetOpenCount,
  blobReady, ORDER_FILES, isRef, readOrder, writeOrder, listOrderFiles, orderFileUrl, deleteOrderFiles } = require('./_lib');

const DAY = 86400;
const money = (cents) => `$${(cents / 100).toFixed(2)}`;

function statusOf(pi) {
  if (pi.status === 'requires_capture') return 'waiting';
  if (pi.status === 'succeeded') return pi.metadata.shipped ? 'shipped' : 'accepted';
  if (pi.status === 'canceled') return pi.metadata.declined ? 'declined' : 'expired';
  return 'unpaid'; // checkout started but not finished
}

function orderOf(cs) {
  const pi = cs.payment_intent && typeof cs.payment_intent === 'object' ? cs.payment_intent : null;
  const ship = (cs.collected_information && cs.collected_information.shipping_details) || null;
  const cust = cs.customer_details || {};
  const a = (ship && ship.address) || {};
  return {
    id: pi ? pi.id : null,
    ref: (cs.metadata && cs.metadata.order) || cs.client_reference_id || cs.id,
    place: (cs.metadata && cs.metadata.place) || '',
    created: cs.created,
    amount: cs.amount_total,
    coupon: (cs.metadata && cs.metadata.coupon) || '',
    noShip: !!(cs.metadata && cs.metadata.noShip),
    discount: (cs.total_details && cs.total_details.amount_discount) || 0,
    status: pi ? statusOf(pi) : 'unpaid',
    holdUntil: pi && pi.status === 'requires_capture' ? pi.created + 7 * DAY : null,
    name: cust.name || (cs.metadata && cs.metadata.customer) || '',
    email: cust.email || cs.customer_email || '',
    shipTo: ship ? [ship.name, a.line1, a.line2, [a.city, a.state, a.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '',
    shipped: pi && pi.metadata.shipped ? pi.metadata.shipped : null,
    tracking: pi && pi.metadata.tracking ? pi.metadata.tracking : '',
  };
}

async function listOrders() {
  const since = Math.floor(Date.now() / 1000) - 120 * DAY;
  const out = [];
  for await (const cs of stripe().checkout.sessions.list({ limit: 100, created: { gte: since }, status: 'complete', expand: ['data.payment_intent'] })) {
    if (cs.metadata && cs.metadata.order) out.push(orderOf(cs));
    if (out.length >= 300) break;
  }
  return out;
}

const giftOf = (g, f) => ({
  id: g.ref, ref: g.ref, kind: 'gift', place: g.place || '', created: g.created, amount: 0, cost: g.cost, price: g.price,
  status: g.status === 'given' ? 'given' : 'making', name: g.name || '', email: g.email || '', shipTo: g.address || '', notes: g.notes || '',
  coupon: g.coupon || '', noShip: !!g.noShip, shipped: g.given || null, tracking: '', files: f ? f.files : [], zipBytes: f ? f.zipBytes : 0,
});

/** Paid orders from Stripe and free ones from storage, newest first, each with the files it has. */
async function allOrders() {
  const files = await listOrderFiles().catch((e) => { console.error('could not list order files', e && e.message); return new Map(); });
  const paid = paymentsReady() ? await listOrders() : [];
  for (const o of paid) { const f = files.get(o.ref); o.kind = 'paid'; o.files = f ? f.files : []; o.zipBytes = f ? f.zipBytes : 0; }
  const giftRefs = [...files].filter(([, f]) => f.files.includes('gift.json')).map(([ref]) => ref);
  const gifts = (await Promise.all(giftRefs.map((ref) => readOrder(ref, 'gift')))).filter(Boolean).map((g) => giftOf(g, files.get(g.ref)));
  return paid.concat(gifts).sort((a, b) => b.created - a.created);
}

async function tellCustomer(pi, subject, body) {
  const email = pi.receipt_email || (pi.metadata && pi.metadata.email);
  let to = email;
  if (!to) { // the checkout session has the address the customer gave
    const s = await stripe().checkout.sessions.list({ payment_intent: pi.id, limit: 1 });
    to = s.data[0] && s.data[0].customer_details && s.data[0].customer_details.email;
  }
  if (!to) return false;
  await sendEmail({ to: [to], reply_to: ownerAddresses()[0], subject, html: body + '<p>mapsrkool</p>' });
  return true;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD.length < 8) return res.status(503).json({ error: 'Add an ADMIN_PASSWORD (8+ characters) to the Vercel project first.' });
  if (!isAdmin(req)) return res.status(401).json({ error: 'Wrong password.' });
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  try {
    if (req.method === 'GET') {
      const q = req.query || {};
      if (q.file) {
        const ref = String(q.file), name = String(q.name || 'design.zip');
        if (!isRef(ref) || !ORDER_FILES[name]) return res.status(400).json({ error: 'Which file?' });
        if (!blobReady()) return res.status(503).json({ error: 'Storage isn’t connected.' });
        return res.status(200).json({ url: await orderFileUrl(ref, name) });
      }
      const shop = await loadShop(true);
      const orders = await allOrders();
      // free orders don't take a place under the open-order limit (that's for customers)
      const open = orders.filter((o) => o.kind === 'paid' && (o.status === 'waiting' || o.status === 'accepted')).length;
      return res.status(200).json({ orders, shop, open, payments: paymentsReady(), storage: blobReady() });
    }
    if (req.method === 'PUT') return res.status(200).json({ shop: await saveShop(b && b.shop) });
    if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST, PUT'); return res.status(405).json({ error: 'Use GET, POST or PUT.' }); }

    if (b && b.ref && ['given', 'making', 'delete'].includes(b.action)) {
      const g = await readOrder(String(b.ref), 'gift');
      if (!g) return res.status(404).json({ error: 'No free order with that number.' });
      if (b.action === 'delete') { await deleteOrderFiles(g.ref); return res.status(200).json({ ok: true, status: 'deleted' }); }
      g.status = b.action;
      g.given = b.action === 'given' ? new Date().toISOString() : null;
      await writeOrder(g);
      return res.status(200).json({ ok: true, status: g.status });
    }

    if (!paymentsReady()) return res.status(503).json({ error: 'Stripe isn’t connected.' });
    const id = String((b && b.id) || '');
    if (!/^pi_[A-Za-z0-9_]+$/.test(id)) return res.status(400).json({ error: 'Which order?' });
    let pi = await stripe().paymentIntents.retrieve(id);
    if (!pi.metadata || !pi.metadata.order) return res.status(404).json({ error: 'That isn’t a mapsrkool order.' });
    const ref = pi.metadata.order, place = pi.metadata.place || 'map';
    let emailed = false;

    if (b.action === 'accept') {
      if (pi.status !== 'requires_capture') return res.status(409).json({ error: `Order ${ref} can’t be accepted: it’s ${statusOf(pi)}.` });
      pi = await stripe().paymentIntents.capture(id, {}, { idempotencyKey: `accept-${id}` });
      emailed = await tellCustomer(pi, `Your map order is confirmed (${ref})`,
        `<p>Good news: we've accepted your order <b>${esc(ref)}</b> and we're starting on your ${esc(place)} map. Your card has now been charged ${esc(money(pi.amount_received))}.</p><p>We'll email you again when it ${pi.metadata.noShip ? 'is ready' : 'ships'}.</p>`).catch(() => false);
    } else if (b.action === 'decline') {
      if (pi.status !== 'requires_capture') return res.status(409).json({ error: `Order ${ref} can’t be declined: it’s ${statusOf(pi)}.` });
      await stripe().paymentIntents.update(id, { metadata: { declined: new Date().toISOString() } });
      pi = await stripe().paymentIntents.cancel(id, {}, { idempotencyKey: `decline-${id}` });
      const note = String((b && b.message) || '').trim().slice(0, 1000);
      emailed = await tellCustomer(pi, `About your map order (${ref})`,
        `<p>Thank you for ordering a ${esc(place)} map. We're sorry, but we can't take on order <b>${esc(ref)}</b> right now.</p>${note ? `<p>${esc(note)}</p>` : ''}<p>The hold on your card has been released, so you haven't been charged. Your bank may take a few days to remove it from your statement.</p><p>You can still download the files from mapsrkool.com and make it yourself.</p>`).catch(() => false);
    } else if (b.action === 'shipped') {
      if (pi.status !== 'succeeded') return res.status(409).json({ error: `Accept order ${ref} before marking it shipped.` });
      const tracking = String((b && b.tracking) || '').trim().slice(0, 200);
      pi = await stripe().paymentIntents.update(id, { metadata: { shipped: new Date().toISOString(), tracking } });
      if (pi.metadata.noShip) emailed = await tellCustomer(pi, `Your map is ready (${ref})`,
        `<p>Your ${esc(place)} map (order <b>${esc(ref)}</b>) is finished, and it's being handed over in person.</p><p>We hope you love it.</p>`).catch(() => false);
      else emailed = await tellCustomer(pi, `Your map is on its way (${ref})`,
        `<p>Your ${esc(place)} map (order <b>${esc(ref)}</b>) has shipped.${tracking ? ` Tracking: <b>${esc(tracking)}</b>.` : ''}</p><p>We hope you love it.</p>`).catch(() => false);
    } else {
      return res.status(400).json({ error: 'Unknown action.' });
    }
    forgetOpenCount();
    return res.status(200).json({ ok: true, status: statusOf(pi), open: isOpen(pi), emailed });
  } catch (e) {
    console.error('orders', e && e.message);
    if (e.status) return res.status(e.status).json({ error: e.message }); // our own (e.g. storage not connected)
    if (/^Stripe/.test(e.type || '')) return res.status(e.statusCode && e.statusCode < 500 ? 409 : 502).json({ error: `Stripe: ${e.message}` });
    return res.status(500).json({ error: 'Something went wrong. Check the order in the Stripe dashboard.' });
  }
};
