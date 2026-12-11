/*
 * api/order.js — "Order this map": emails the shop owner the customer's details and design.
 *
 * Vercel function, no dependencies. Sends through Resend (https://resend.com).
 * Environment variables (set in the Vercel project, never in the code):
 *   RESEND_API_KEY  Resend API key
 *   ORDER_TO        where orders are emailed (your address)
 *   ORDER_FROM      optional sender, default "mapsrkool orders <onboarding@resend.dev>"
 *                   (Resend's test sender can only email the Resend account's own address;
 *                   verify a domain in Resend to send from your own)
 *
 * Request: POST JSON { name, email, address, notes, website (spam trap, must be empty),
 *   design: { place, summary, settings (object) }, preview (PNG data URL), zip (base64), zipName }
 */
'use strict';

const MAX = { name: 120, email: 200, address: 1200, notes: 4000, summary: 4000, place: 200 };
const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const safeName = (s) => String(s || 'design').replace(/[^\w.-]+/g, '-').slice(0, 80);

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Use POST.' });
  }
  const key = process.env.RESEND_API_KEY, to = process.env.ORDER_TO;
  if (!key || !to) return res.status(503).json({ error: 'Ordering isn’t set up yet. Please try again later.' });

  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  if (!b || typeof b !== 'object') return res.status(400).json({ error: 'Bad request.' });
  if (b.website) return res.status(200).json({ ok: true }); // spam trap: pretend it worked

  const name = str(b.name, MAX.name), email = str(b.email, MAX.email);
  const address = str(b.address, MAX.address), notes = str(b.notes, MAX.notes);
  if (!name) return res.status(400).json({ error: 'Please give your name.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Please give a valid email address.' });
  if (!address) return res.status(400).json({ error: 'Please give a shipping address.' });

  const d = b.design && typeof b.design === 'object' ? b.design : {};
  const place = str(d.place, MAX.place) || 'Untitled map';
  const summary = str(d.summary, MAX.summary);
  const slug = safeName(b.zipName ? String(b.zipName).replace(/\.zip$/i, '') : place);

  const attachments = [];
  if (d.settings && typeof d.settings === 'object') {
    attachments.push({ filename: `${slug}-settings.json`, content: Buffer.from(JSON.stringify(d.settings, null, 2)).toString('base64') });
  }
  const m = typeof b.preview === 'string' && /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(b.preview);
  if (m) attachments.push({ filename: `${slug}-preview.png`, content: m[1] });
  const hasZip = typeof b.zip === 'string' && /^[A-Za-z0-9+/=]+$/.test(b.zip);
  if (hasZip) attachments.push({ filename: `${slug}.zip`, content: b.zip });

  const html = `<h2>New map order: ${esc(place)}</h2>
<table cellpadding="4" style="border-collapse:collapse">
<tr><th align="left">Name</th><td>${esc(name)}</td></tr>
<tr><th align="left">Email</th><td>${esc(email)}</td></tr>
<tr><th align="left" valign="top">Ship to</th><td style="white-space:pre-wrap">${esc(address)}</td></tr>
${notes ? `<tr><th align="left" valign="top">Notes</th><td style="white-space:pre-wrap">${esc(notes)}</td></tr>` : ''}
</table>
<h3>Design</h3>
<pre style="white-space:pre-wrap;font-family:inherit">${esc(summary)}</pre>
<p>${hasZip ? 'The design files are attached as a ZIP (SVG/3MF; the PDFs and STLs are left out to keep it small: rebuild the full set in mapsrkool if you need them).' : '<b>The design ZIP was too large to attach.</b> The settings file is attached; ask the customer for the ZIP, or rebuild the design in mapsrkool from the same area and settings.'}</p>
<p>Reply to this email to answer ${esc(name)} directly.</p>`;

  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: process.env.ORDER_FROM || 'mapsrkool orders <onboarding@resend.dev>',
        to: to.split(',').map((x) => x.trim()).filter(Boolean),
        reply_to: email,
        subject: `Map order: ${place} — ${name}`.slice(0, 200),
        html,
        attachments,
      }),
    });
    if (!r.ok) {
      console.error('resend error', r.status, (await r.text()).slice(0, 500));
      return res.status(502).json({ error: 'Your order couldn’t be sent right now. Please try again in a few minutes.' });
    }
    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error('order failed', e);
    return res.status(502).json({ error: 'Your order couldn’t be sent right now. Please try again in a few minutes.' });
  }
};
