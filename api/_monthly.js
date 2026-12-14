// Monthly gifts (Dec 2026): Stripe Subscriptions on the DONATION account, managed by donors in the Stripe customer portal.
// - Product "Monthly gift to Open Universe" has a fixed id (oi_monthly_gift); each subscription prices it with price_data.
// - Every monthly signup gets its OWN new Stripe customer, so a portal link only ever shows that donor's monthly gift.
// - Manage links are signed (MANAGE_LINK_SECRET) and expire; the page never opens a portal from an unverified email,
//   it emails a link to that address instead (api/manage-request.js -> api/manage.js).
// - The Open Gift for monthly donors: one card per full $1,000 of cumulative monthly gifts (api/stripe-webhook.js, invoice.paid).
const crypto = require('crypto');
const { stripe, listAll } = require('./_stripe');
const aog = require('./_art-of-giving');

const PRODUCT_ID = 'oi_monthly_gift';
const PRODUCT_NAME = 'Monthly gift to Open Universe';
const PORTAL_KEY = 'donate_monthly';
const SITE = 'https://donate.openinvitational.org';
const MANAGE_PAGE = SITE + '/#manage';

async function ensureProduct() {
  try { return await stripe('GET', '/products/' + PRODUCT_ID); } catch (e) { if (e.status !== 404) throw e; }
  try {
    return await stripe('POST', '/products', { id: PRODUCT_ID, name: PRODUCT_NAME, description: 'Recurring tax-deductible donation to Open Universe Inc., a 501(c)(3) (EIN ' + aog.EIN + '), for Open Invitational.', metadata: { type: 'donation', recurring: 'monthly' } });
  } catch (e) { if (e.status === 400 && /already exists/i.test(e.message)) return stripe('GET', '/products/' + PRODUCT_ID); throw e; }
}

/** Receipt wording on every monthly invoice (Stripe shows the subscription description on invoices/receipts). */
function description(totalCents, feeCents, declined) {
  const gift = totalCents - feeCents;
  const every = aog.ART_OF_GIVING.everyUsd * 100, card = aog.ART_OF_GIVING.cardUsd * 100;
  const head = 'Monthly donation to Open Universe Inc., a 501(c)(3) (EIN ' + aog.EIN + '), for Open Invitational: ' + aog.usd(totalCents) + '/month' +
    (feeCents ? ' (gift ' + aog.usd(gift) + ' + ' + aog.usd(feeCents) + ' to cover card processing fees)' : '') + '. ';
  const benefit = declined
    ? 'No goods or services were provided in exchange for this contribution. '
    : 'No goods or services were provided, except The Open Gift: a ' + aog.usd(card) + ' Open Invitational gift card each time your monthly giving reaches ' +
      aog.usd(every) + ' (that ' + aog.usd(every) + ' is then ' + aog.usd(every - card) + ' tax-deductible). ';
  return (head + benefit + 'Manage or cancel your monthly gift: ' + MANAGE_PAGE).slice(0, 500);
}

/** Customer portal configuration (cancel + update card + invoice history). Found by metadata, created once. */
async function ensurePortalConfig() {
  const all = await listAll('/billing_portal/configurations', { active: true });
  const found = all.find((c) => c.metadata && c.metadata.oi_key === PORTAL_KEY);
  if (found) return found;
  return stripe('POST', '/billing_portal/configurations', {
    business_profile: { headline: 'Open Invitational: manage your monthly gift' },
    default_return_url: SITE + '/',
    features: {
      subscription_cancel: { enabled: true, mode: 'immediately', proration_behavior: 'none' },
      payment_method_update: { enabled: true },
      invoice_history: { enabled: true },
      customer_update: { enabled: true, allowed_updates: ['email', 'name'] },
      subscription_update: { enabled: false },
    },
    metadata: { oi_key: PORTAL_KEY },
  });
}

// ── signed manage links ──
const linkSecret = () => process.env.MANAGE_LINK_SECRET || '';
const b64u = (s) => Buffer.from(s).toString('base64url');
function manageToken(customerId, ttlSec) {
  if (!linkSecret()) throw new Error('MANAGE_LINK_SECRET not set');
  const body = b64u(customerId + '.' + (Math.floor(Date.now() / 1000) + ttlSec));
  return body + '.' + crypto.createHmac('sha256', linkSecret()).update('manage:' + body).digest('base64url');
}
function readToken(t) {
  const [body, sig] = String(t || '').split('.');
  if (!body || !sig || !linkSecret()) return null;
  const want = Buffer.from(crypto.createHmac('sha256', linkSecret()).update('manage:' + body).digest('base64url'));
  const got = Buffer.from(sig);
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  const [cus, exp] = Buffer.from(body, 'base64url').toString('utf8').split('.');
  if (!/^cus_[A-Za-z0-9]+$/.test(cus || '') || !(Number(exp) > Date.now() / 1000)) return null;
  return cus;
}
const manageUrl = (origin, customerId, ttlSec) => (origin || SITE) + '/api/manage?t=' + manageToken(customerId, ttlSec);

const isMonthlyDonation = (md) => !!md && md.type === 'donation' && md.recurring === 'monthly';

module.exports = { PRODUCT_ID, PRODUCT_NAME, SITE, MANAGE_PAGE, ensureProduct, description, ensurePortalConfig, manageToken, readToken, manageUrl, isMonthlyDonation };
