/*
 * api/_coupons.js — coupon codes (shared; not served). They live in Stripe, so Stripe enforces "one use each":
 *   a batch made in /admin  = one Stripe coupon (the percent off)
 *   each code in it         = one Stripe promotion code, with max_redemptions 1
 * What a code works on (map types, size, layers, woods), whether it skips shipping, and the owner's note are in the promotion code's metadata; we check
 * the limits ourselves (LMPrice.couponProblem). An order that comes to $0 never reaches Stripe Checkout, so claimFree() marks its
 * code used instead (metadata.used = the order number). Test sites use the Stripe sandbox, so their codes don't work on the live site.
 */
'use strict';
const crypto = require('crypto');
const { LMPrice, stripe } = require('./_lib');

const APP = 'mapsrkool';
const MAX_BATCH = 100, MAX_LISTED = 1000;
const bad = (message) => Object.assign(new Error(message), { status: 400, coupon: true });

/** How people type codes varies: "map k7q2-m9xd" is MAPK7Q2M9XD. */
const cleanCode = (v) => (typeof v === 'string' ? v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 40) : '');

const LETTERS = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'; // no look-alikes (0/O, 1/I/L, U/V)
const newCode = () => 'MAP' + Array.from({ length: 8 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');

/** Types this code works on; [] means any map. */
const typesOf = (pc) => String((pc.metadata && pc.metadata.types) || '').split(',').filter((t) => LMPrice.MAP_TYPES[t]);

const woodsOf = (pc) => String((pc.metadata && pc.metadata.woods) || '').split(',').filter((w) => LMPrice.MAP_WOODS[w]);

function view(pc) {
  const c = pc.promotion && pc.promotion.coupon;
  return {
    id: pc.id, code: pc.code, created: pc.created, batch: c && typeof c === 'object' ? c.id : c,
    percent: c && typeof c === 'object' ? c.percent_off : null,
    types: typesOf(pc), woods: woodsOf(pc), maxIn: Number(pc.metadata && pc.metadata.maxIn) || 0, maxLayers: Number(pc.metadata && pc.metadata.maxLayers) || 0, noPrinted: !!(pc.metadata && pc.metadata.noPrinted), noShip: !!(pc.metadata && pc.metadata.noShip), note: (pc.metadata && pc.metadata.note) || '', cardText: (pc.metadata && pc.metadata.cardText) || '',
    status: pc.times_redeemed > 0 || (pc.metadata && pc.metadata.used) ? 'used' : pc.active ? 'unused' : 'off',
  };
}

/** What the map maker greys out. */
const limitsOf = ({ types, woods, maxIn, maxLayers, noPrinted }) => ({ types, woods, maxIn, maxLayers, noPrinted });

/** The code, if it can be used on this design; otherwise throws an error to show the customer. */
async function findCoupon(input, settings) {
  const code = cleanCode(input);
  if (!code) throw bad('Enter a coupon code.');
  const page = await stripe().promotionCodes.list({ code, limit: 10, expand: ['data.promotion.coupon'] });
  const ours = page.data.filter((pc) => pc.metadata && pc.metadata.app === APP).map(view);
  const c = ours.find((x) => x.status === 'unused') || ours[0];
  if (!c || !(c.percent > 0)) throw bad('We don’t recognise that coupon code.');
  if (c.status === 'used') throw bad('That coupon code has already been used.');
  if (c.status === 'off') throw bad('That coupon code is no longer valid.');
  const problem = LMPrice.couponProblem(c, settings);
  if (problem) throw Object.assign(bad(problem), { wrongMap: true, limits: limitsOf(c) });
  return c;
}

async function listCoupons() {
  const out = [];
  for await (const pc of stripe().promotionCodes.list({ limit: 100, expand: ['data.promotion.coupon'] })) {
    if (pc.metadata && pc.metadata.app === APP) out.push(view(pc));
    if (out.length >= MAX_LISTED) break;
  }
  return out;
}

async function makeCoupons(input) {
  const b = input || {};
  const count = Number(b.count), percent = Number(b.percent);
  if (!Number.isInteger(count) || count < 1 || count > MAX_BATCH) throw bad(`Make between 1 and ${MAX_BATCH} codes at a time.`);
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) throw bad('Percent off must be a whole number from 1 to 100.');
  const all = Object.keys(LMPrice.MAP_TYPES);
  const types = all.filter((t) => Array.isArray(b.types) && b.types.includes(t));
  if (!types.length) throw bad('Pick at least one type of map.');
  const woodKeys = Object.keys(LMPrice.MAP_WOODS);
  const woods = Array.isArray(b.woods) ? woodKeys.filter((w) => b.woods.includes(w)) : woodKeys;
  if (!woods.length) throw bad('Pick at least one wood or colour.');
  const maxIn = Number(b.maxIn || 0), maxLayers = Number(b.maxLayers || 0); // 0 or blank: no limit
  if (!Number.isFinite(maxIn) || maxIn < 0 || maxIn > 100) throw bad('The biggest size must be a number of inches, or blank for no limit.');
  if (!Number.isInteger(maxLayers) || maxLayers < 0 || maxLayers > 12) throw bad('The most layers must be a whole number from 1 to 12, or blank for no limit.');
  const metadata = { app: APP, types: types.length === all.length ? '' : types.join(','), woods: woods.length === woodKeys.length ? '' : woods.join(','),
    maxIn: maxIn ? String(maxIn) : '', maxLayers: maxLayers ? String(maxLayers) : '', noPrinted: b.noPrinted === true ? '1' : '', noShip: b.noShip === true ? '1' : '', note: String(b.note || '').trim().slice(0, 200),
    cardText: String(b.cardText || '').trim().slice(0, 200) };
  const coupon = await stripe().coupons.create({ percent_off: percent, duration: 'once', name: `${percent}% off your map`, metadata: { app: APP } });
  const made = [];
  try {
    while (made.length < count) { // a few at a time, to stay under Stripe's rate limit
      const n = Math.min(5, count - made.length);
      const got = await Promise.allSettled(Array.from({ length: n }, () => stripe().promotionCodes.create({
        promotion: { type: 'coupon', coupon: coupon.id }, code: newCode(), max_redemptions: 1, metadata,
      })));
      made.push(...got.filter((r) => r.status === 'fulfilled').map((r) => r.value.code));
      const failed = got.find((r) => r.status === 'rejected');
      if (failed) throw failed.reason;
    }
  } catch (e) {
    if (!made.length) throw e;
    console.error('coupon batch stopped early', e && e.message);
    return { made, error: `Only ${made.length} of ${count} codes were made: ${e.message}` };
  }
  return { made };
}

/** Use up a code for an order with nothing to pay. The idempotency key lets only one order have it. */
async function claimFree(id, ref) {
  try {
    await stripe().promotionCodes.update(id, { active: false, metadata: { used: ref } }, { idempotencyKey: `claim-${id}` });
  } catch (e) {
    if (e.type === 'StripeIdempotencyError') throw bad('That coupon code has already been used.');
    throw e;
  }
}

async function turnOff(id) {
  if (!/^promo_[A-Za-z0-9_]+$/.test(String(id || ''))) throw bad('Which code?');
  const pc = await stripe().promotionCodes.retrieve(id);
  if (!pc.metadata || pc.metadata.app !== APP) throw bad('That isn’t a mapsrkool code.');
  await stripe().promotionCodes.update(id, { active: false });
}

/** Block (or allow) 3D-printed parts in wooden maps for a batch's unused codes, including ones already handed out. */
async function setNoPrinted(batch, on) {
  const codes = (await listCoupons()).filter((c) => c.batch === batch && c.status === 'unused' && c.noPrinted !== on);
  for (let i = 0; i < codes.length; i += 5) { // a few at a time, to stay under Stripe's rate limit
    const got = await Promise.allSettled(codes.slice(i, i + 5).map((c) => stripe().promotionCodes.update(c.id, { metadata: { noPrinted: on ? '1' : '' } })));
    const failed = got.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
  }
}

module.exports = { cleanCode, limitsOf, findCoupon, listCoupons, makeCoupons, claimFree, turnOff, setNoPrinted };
