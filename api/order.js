/*
 * api/order.js — "Order this map": prices the design, keeps its files in private storage, emails the
 * shop owner the customer's details, and (when Stripe is connected) starts a Stripe Checkout to pay for it.
 *
 * Free orders (things you make for friends and family): send gift: true with the admin password as
 * "Authorization: Bearer <password>". They skip Stripe and the email, and are tracked in /admin.
 *
 * A coupon that covers everything (100% off, no shipping) leaves nothing to pay, so that order skips
 * Stripe too: it's kept like a free order, and both the shop owner and the customer are emailed.
 *
 * Environment variables (set in the Vercel project, never in the code):
 *   RESEND_API_KEY     Resend API key
 *   ORDER_TO           where orders are emailed (your address)
 *   ORDER_FROM         optional sender, default "mapsrkool orders <onboarding@resend.dev>"
 *                      (Resend's test sender can only email the Resend account's own address;
 *                      verify a domain in Resend to send from your own)
 *   STRIPE_SECRET_KEY  optional: with it, checkout holds the amount on the customer's card until
 *                      you accept the order in /admin (or decline it, releasing the hold);
 *                      without it, the order is emailed and you send a payment link yourself
 *
 * Request: POST JSON { name, email, address, notes, website (spam trap, must be empty), gift,
 *   design: { place, summary, settings: { meta, settings } }, preview (PNG data URL),
 *   coupon (optional code), zip (base64, only when storage isn't connected), zipName }
 * Response: { ok, ref, total, url (Stripe Checkout, when payments are on),
 *   upload: { url, headers } where the browser PUTs the full design ZIP (when storage is connected) }
 *
 * The price is always worked out here from the design's settings, never taken from the browser.
 */
'use strict';
const crypto = require('crypto');
const { LMPrice, loadRates, paymentsReady, stripe, orderStatus, forgetOpenCount, isAdmin, blobReady, writeOrder, putOrderFile, zipUploadUrl, deleteOrderFiles, sendEmail, ownerAddresses } = require('./_lib');
const { cleanCode, findCoupon, claimFree } = require('./_coupons');

const MAX = { name: 120, email: 200, address: 1200, notes: 4000, summary: 4000, place: 200 };
const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const safeName = (s) => String(s || 'design').replace(/[^\w.-]+/g, '-').slice(0, 80);

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Use POST.' });
  }
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  if (!b || typeof b !== 'object') return res.status(400).json({ error: 'Bad request.' });
  if (b.website) return res.status(200).json({ ok: true }); // spam trap: pretend it worked

  const gift = b.gift === true;
  if (gift) {
    if (!process.env.ADMIN_PASSWORD) return res.status(503).json({ error: 'Add an ADMIN_PASSWORD to the Vercel project first.' });
    if (!isAdmin(req)) return res.status(401).json({ error: 'Wrong password.' });
    if (!blobReady()) return res.status(503).json({ error: 'Storage isn’t connected, so free orders can’t be kept.' });
  }
  const key = process.env.RESEND_API_KEY, to = process.env.ORDER_TO;
  // Preview deployments can take test orders without email (the order still shows in /admin);
  // in production the owner has to hear about paid orders, so email is required. Free orders send none.
  const emailOff = !key || !to;
  if (!gift && emailOff && (process.env.VERCEL_ENV === 'production' || !paymentsReady())) return res.status(503).json({ error: 'Ordering isn’t set up yet. Please try again later.' });

  const name = str(b.name, MAX.name), email = str(b.email, MAX.email);
  const address = str(b.address, MAX.address), notes = str(b.notes, MAX.notes);
  if (!name) return res.status(400).json({ error: gift ? 'Who is it for?' : 'Please give your name.' });
  if ((!gift || email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Please give a valid email address.' });
  const paying = paymentsReady() && !gift;
  if (!gift && !address && !paying) return res.status(400).json({ error: 'Please give a shipping address.' });

  const d = b.design && typeof b.design === 'object' ? b.design : {};
  const built = d.settings && typeof d.settings === 'object' ? d.settings.settings : null;
  const { rates } = await loadRates();
  let q = LMPrice.quote(built, rates);
  if (!q.ok && !gift) return res.status(400).json({ error: q.reason });
  const open = gift ? { accepting: true, confirmDays: 2 } : await orderStatus(); // your own orders ignore the pause and the limit
  if (!open.accepting) return res.status(409).json({ error: open.reason, closed: true });
  // a code that no longer works stops the order, rather than quietly charging the full price
  let coupon = null;
  if (!gift && cleanCode(b.coupon)) {
    if (!paying) return res.status(400).json({ error: 'Coupon codes can’t be used right now. Remove the code to order at the full price.', couponError: true });
    try { coupon = await findCoupon(b.coupon, built); } catch (e) {
      if (e.coupon) return res.status(400).json({ error: e.message, couponError: true });
      console.error('coupon check failed', e && e.message);
      return res.status(502).json({ error: 'We couldn’t check your coupon code right now. Please try again in a few minutes.' });
    }
    q = LMPrice.applyCoupon(q, coupon);
    if (q.free && !blobReady()) return res.status(503).json({ error: 'Free orders can’t be taken right now. Please try again later.' });
    if (!q.free && q.total < 0.5) return res.status(400).json({ error: 'This order comes to less than Stripe can charge. Get in touch and we’ll sort it out for you.' });
  }
  const free = !!q.free, noShip = !!q.noShip;
  const ref = 'MK-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const place = str(d.place, MAX.place) || 'Untitled map';
  const summary = str(d.summary, MAX.summary);
  const slug = safeName(b.zipName ? String(b.zipName).replace(/\.zip$/i, '') : place);

  const attachments = [], stored = [];
  if (d.settings && typeof d.settings === 'object') {
    const json = Buffer.from(JSON.stringify(d.settings, null, 2));
    attachments.push({ filename: `${slug}-settings.json`, content: json.toString('base64') });
    stored.push(['settings.json', json]);
  }
  const m = typeof b.preview === 'string' && /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(b.preview);
  if (m) { attachments.push({ filename: `${slug}-preview.png`, content: m[1] }); stored.push(['preview.png', Buffer.from(m[1], 'base64')]); }
  const hasZip = typeof b.zip === 'string' && /^[A-Za-z0-9+/=]+$/.test(b.zip);
  if (hasZip) attachments.push({ filename: `${slug}.zip`, content: b.zip });

  // keep the order and its design in storage; the browser then uploads the full ZIP itself
  const storage = blobReady();
  let upload = null;
  const record = {
    ref, kind: gift || free ? 'gift' : 'paid', created: Math.floor(Date.now() / 1000), status: gift || free ? 'making' : 'checkout',
    place, summary, name, email, address, notes,
    price: free ? q.made : q.ok ? q.total : null, cost: q.ok && q.cost != null ? Math.round(q.cost * 100) / 100 : null,
    coupon: coupon ? coupon.code : undefined, noShip: noShip || undefined,
  };
  if (storage) {
    try {
      await writeOrder(record);
      await Promise.all(stored.map(([file, body]) => putOrderFile(ref, file, body)));
      upload = await zipUploadUrl(ref);
    } catch (e) {
      console.error(`order ${ref}: storage failed`, e && e.message);
      if (gift || free) return res.status(502).json({ error: 'The order couldn’t be saved right now. Please try again.' });
    }
  }
  if (free) { // after saving, so a storage problem doesn't use up the code
    try { await claimFree(coupon.id, ref); } catch (e) {
      await deleteOrderFiles(ref).catch(() => {});
      if (e.coupon) return res.status(400).json({ error: e.message, couponError: true });
      console.error('coupon claim failed', e && e.message);
      return res.status(502).json({ error: 'Your order couldn’t be placed right now. Please try again in a few minutes.' });
    }
  }
  if (gift) return res.status(200).json({ ok: true, ref, gift: true, total: 0, upload });

  const priceRows = q.lines.map((l) => `<tr><td>${esc(l.label)}</td><td align="right">${LMPrice.fmt(l.amount)}</td></tr>`).join('') +
    (coupon ? `<tr><td>Coupon ${esc(coupon.code)} (${coupon.percent}% off)</td><td align="right">−${LMPrice.fmt(q.discount)}</td></tr>` : '') +
    `<tr><td>${noShip ? 'No shipping (handed over in person)' : 'Packing and shipping (US)'}</td><td align="right">${LMPrice.fmt(q.shipping)}</td></tr>` +
    `<tr><th align="left">Total</th><th align="right">${LMPrice.fmt(q.total)}</th></tr>` +
    (q.cost != null ? `<tr><td style="color:#888">Estimated cost to make</td><td align="right" style="color:#888">${LMPrice.fmt(q.cost)}</td></tr>` : '');

  // Stripe Checkout first, so the email can say whether payment is pending
  let session = null;
  if (paying && !free) {
    const origin = `https://${req.headers['x-forwarded-host'] || req.headers.host}`;
    try {
      session = await stripe().checkout.sessions.create({
        mode: 'payment',
        customer_email: email,
        client_reference_id: ref,
        line_items: [{
          quantity: 1,
          price_data: {
            currency: 'usd',
            unit_amount: Math.round(q.made * 100),
            product_data: { name: `Custom wooden map: ${place}`.slice(0, 250), description: summary.split('\n').slice(2, 4).join(' · ').slice(0, 500) || undefined },
          },
        }],
        shipping_address_collection: noShip ? undefined : { allowed_countries: ['US'] },
        shipping_options: noShip ? undefined : [{ shipping_rate_data: {
          type: 'fixed_amount', display_name: 'Packing and shipping (US)',
          fixed_amount: { amount: Math.round(q.shipping * 100), currency: 'usd' },
          delivery_estimate: { minimum: { unit: 'business_day', value: q.days[0] + 3 }, maximum: { unit: 'business_day', value: q.days[1] + 7 } },
        } }],
        discounts: coupon ? [{ promotion_code: coupon.id }] : undefined, // Stripe marks the code used when they finish paying
        metadata: Object.assign({ order: ref, place: place.slice(0, 400), customer: name.slice(0, 400) }, coupon ? { coupon: coupon.code } : {}, noShip ? { noShip: '1' } : {}),
        // hold the amount; nothing is charged until the order is accepted in /admin
        payment_intent_data: { capture_method: 'manual', metadata: Object.assign({ order: ref, place: place.slice(0, 400) }, noShip ? { noShip: '1' } : {}), description: `mapsrkool order ${ref}` },
        custom_text: { submit: { message: `Your card is only charged once we accept your order, within ${open.confirmDays} days. If we can't take it on, the hold is released and you pay nothing.` } },
        integration_identifier: 'mapsrkool-order-qhtwzmpd',
        success_url: `${origin}/app?paid=${ref}&days=${open.confirmDays}${noShip ? '&noship=1' : ''}`,
        cancel_url: `${origin}/app?order=cancelled`,
      });
      if (session.amount_total !== Math.round(q.total * 100)) console.error(`order ${ref}: Stripe's total (${session.amount_total}) differs from ours (${q.total})`);
    } catch (e) {
      console.error('stripe checkout failed', e && e.message);
      return res.status(502).json({ error: 'Payment couldn’t be started right now. Please try again in a few minutes.' });
    }
  }

  const html = `<h2>${session ? 'New map order (awaiting payment)' : free ? 'New free map order (coupon)' : 'New map order'}: ${esc(place)}</h2>
<p><b>Order ${ref}</b>${session ? ` · Stripe Checkout ${esc(session.id)}. You'll get a second email once the customer pays; then accept or decline it in /admin.` : free ? ` · Coupon ${esc(coupon.code)} covers it, so there's nothing to pay. It's on your to-do list in /admin.` : ' · Payments aren’t connected: send the customer a payment link for the total below.'}</p>
<table cellpadding="4" style="border-collapse:collapse">
<tr><th align="left">Name</th><td>${esc(name)}</td></tr>
<tr><th align="left">Email</th><td>${esc(email)}</td></tr>
<tr><th align="left" valign="top">Ship to</th><td style="white-space:pre-wrap">${noShip ? 'No shipping: hand it over in person' : address ? esc(address) : 'Collected at checkout (in the payment email)'}</td></tr>
${notes ? `<tr><th align="left" valign="top">Notes</th><td style="white-space:pre-wrap">${esc(notes)}</td></tr>` : ''}
</table>
<h3>Price</h3>
<table cellpadding="4" style="border-collapse:collapse">${priceRows}</table>
<h3>Design</h3>
<pre style="white-space:pre-wrap;font-family:inherit">${esc(summary)}</pre>
<p>${upload ? `<b>Print files:</b> the full design ZIP (3MF, STLs, PDFs and SVGs) is under order ${ref} in <a href="https://${esc(req.headers['x-forwarded-host'] || req.headers.host)}/admin">/admin</a>, with a download button. The settings and preview are attached here too.`
  : hasZip ? 'The design files are attached as a ZIP (SVG/3MF; the PDFs and STLs are left out to keep it small: rebuild the full set in mapsrkool if you need them).'
  : '<b>The design ZIP was too large to attach.</b> The settings file is attached; ask the customer for the ZIP, or rebuild the design in mapsrkool from the same area and settings.'}</p>
<p>Reply to this email to answer ${esc(name)} directly.</p>`;

  if (free) { // it's saved and in /admin, so an email problem doesn't fail the order
    const first = name.split(/\s+/)[0];
    if (!emailOff) {
      await sendEmail({ to: ownerAddresses(), reply_to: email, subject: `Free map order ${ref}: ${place} — ${name}`.slice(0, 200), html, attachments }).catch((e) => console.error(`order ${ref}: owner email failed`, e && e.message));
      await sendEmail({ to: [email], reply_to: ownerAddresses()[0], subject: `We've got your map order (${ref})`,
        html: `<p>Hi ${esc(first)},</p><p>We've got your order for a ${esc(place)} map. Your coupon covers it, so there's nothing to pay, and it will be handed to you in person.</p><p>Your order number is <b>${esc(ref)}</b>. Just reply to this email if you have a question.</p><p>mapsrkool</p>` }).catch((e) => console.error(`order ${ref}: customer email failed`, e && e.message));
    }
    return res.status(200).json({ ok: true, ref, total: 0, free: true, upload });
  }
  if (emailOff) {
    console.warn(`order ${ref}: email isn't set up, so no order email was sent (preview test)`);
    forgetOpenCount();
    return res.status(200).json({ ok: true, ref, total: q.total, url: session ? session.url : null, upload });
  }
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: process.env.ORDER_FROM || 'mapsrkool orders <onboarding@resend.dev>',
        to: to.split(',').map((x) => x.trim()).filter(Boolean),
        reply_to: email,
        subject: `${session ? 'Map order (awaiting payment)' : 'Map order'} ${ref}: ${place} — ${name}`.slice(0, 200),
        html,
        attachments,
      }),
    });
    if (!r.ok) {
      console.error('resend error', r.status, (await r.text()).slice(0, 500));
      return res.status(502).json({ error: 'Your order couldn’t be sent right now. Please try again in a few minutes.' });
    }
    forgetOpenCount();
    return res.status(200).json({ ok: true, ref, total: q.total, url: session ? session.url : null, upload });
  } catch (e) {
    console.error('order failed', e);
    return res.status(502).json({ error: 'Your order couldn’t be sent right now. Please try again in a few minutes.' });
  }
};
