/*
 * api/stripe-webhook.mjs — Stripe tells us when an order is paid (or a delayed payment fails).
 *
 * Register https://mapsrkool.com/api/stripe-webhook in Stripe (Developers → Webhooks) for:
 *   checkout.session.completed, checkout.session.async_payment_succeeded, checkout.session.async_payment_failed
 * and put its signing secret in STRIPE_WEBHOOK_SECRET. Every event's signature is checked
 * before anything happens.
 *
 * Checkout holds the amount on the card (manual capture). When the customer finishes, the shop
 * owner (ORDER_TO) gets "New order to review" with the amount and shipping address, and the
 * customer gets "we've got your order". Accepting or declining happens in /admin (api/orders.js).
 *
 * Uses the Web Request API so the raw body reaches the signature check untouched.
 */
import lib from './_lib.js';

const { stripe, webhookSecrets, paymentsReady, sendEmail, ownerAddresses, esc, loadShop, forgetOpenCount } = lib;

const money = (cents, cur) => `${(cents / 100).toFixed(2)} ${String(cur || 'usd').toUpperCase()}`;

function addressText(d) {
  const a = (d && d.address) || {};
  return [d && d.name, a.line1, a.line2, [a.city, a.state, a.postal_code].filter(Boolean).join(' '), a.country].filter(Boolean).join('\n');
}

/** status: 'held' (waiting for the shop to accept), 'paid' or 'failed' */
async function notify(session, status) {
  const paid = status !== 'failed';
  const ref = (session.metadata && session.metadata.order) || session.client_reference_id || session.id;
  const place = (session.metadata && session.metadata.place) || 'map';
  const ship = session.collected_information && session.collected_information.shipping_details;
  const cust = session.customer_details || {};
  const to = ownerAddresses();
  if (!to.length) { console.error('ORDER_TO not set; paid order', ref); return; }
  const shop = await loadShop();
  const html = paid
    ? `<h2>${status === 'held' ? 'New order to review' : 'Paid'}: order ${esc(ref)} (${esc(place)})</h2>
<p><b>${esc(money(session.amount_total, session.currency))}</b> ${status === 'held' ? 'is held on the card of' : 'received from'} ${esc(cust.name || '')} &lt;${esc(cust.email || '')}&gt;.</p>
${status === 'held' ? `<p><b>Accept or decline it in /admin within ${shop.confirmDays} days</b> (the customer was told that; Stripe releases the hold after 7). Nothing is charged until you accept.</p>` : ''}
<h3>Ship to</h3><pre style="font-family:inherit">${esc((session.metadata && session.metadata.noShip) ? 'No shipping: hand it over in person' : addressText(ship) || addressText(cust) || 'No address collected')}</pre>
<p>The print files download from order ${esc(ref)} in /admin (older orders: the earlier email). Stripe payment: ${esc(session.payment_intent || session.id)}.</p>`
    : `<h2>Payment failed: order ${esc(ref)} (${esc(place)})</h2>
<p>The delayed payment for this order didn't go through. Don't make it yet; you may want to contact ${esc(cust.email || 'the customer')}.</p>`;
  await sendEmail({
    to,
    reply_to: cust.email || undefined,
    subject: `${status === 'held' ? 'New order to review' : paid ? 'Paid' : 'Payment failed'}: map order ${ref}, ${place}`.slice(0, 200),
    html,
  });
  if (status === 'held' && cust.email) {
    await sendEmail({
      to: [cust.email],
      reply_to: to[0],
      subject: `We've got your map order (${ref})`,
      html: `<p>Hi ${esc((cust.name || '').split(' ')[0] || 'there')},</p>
<p>Thanks for ordering your ${esc(place)} map. We'll look over your design and confirm within ${shop.confirmDays} days.</p>
<p>Your card has a hold of <b>${esc(money(session.amount_total, session.currency))}</b>, but you're only charged once we accept the order. If we can't take it on, the hold is released and you pay nothing.</p>
<p>Your order number is <b>${esc(ref)}</b>. Just reply to this email if you have a question.</p>
<p>mapsrkool</p>`,
    }).catch((e) => console.error('customer email failed', ref, e && e.message)); // the owner email matters more
  }
}

export async function POST(request) {
  const secrets = paymentsReady() ? await webhookSecrets() : [];
  if (!secrets.length) return new Response('Webhook not configured', { status: 503 });
  const sig = request.headers.get('stripe-signature');
  const body = await request.text();
  let event = null;
  for (const secret of secrets) {
    try { event = stripe().webhooks.constructEvent(body, sig, secret); break; } catch (e) { /* try the next */ }
  }
  if (!event) return new Response('Bad signature', { status: 400 });
  try {
    const s = event.data.object;
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      // a held payment completes "unpaid" with its PaymentIntent waiting for capture
      const pi = s.payment_intent ? await stripe().paymentIntents.retrieve(typeof s.payment_intent === 'string' ? s.payment_intent : s.payment_intent.id) : null;
      if (pi && pi.status === 'requires_capture') await notify(s, 'held');
      else if (s.payment_status === 'paid') await notify(s, 'paid');
      forgetOpenCount();
    } else if (event.type === 'checkout.session.async_payment_failed') {
      await notify(s, 'failed');
    }
  } catch (e) {
    console.error('webhook handling failed', event.type, e && e.message);
    return new Response('Handler error', { status: 500 }); // Stripe retries
  }
  return new Response(JSON.stringify({ received: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}
