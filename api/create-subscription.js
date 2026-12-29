// Monthly gift: creates a Stripe Subscription (new customer per signup, default_incomplete) and returns the first invoice's
// PaymentIntent client secret; the page confirms it with the same Stripe Elements card form as one-time gifts.
// The page sends the GIFT in `amount`; the processing fee (if the donor covers it) is computed here, as for one-time gifts.
const fees = require('./_fees');
const monthly = require('./_monthly');
const { stripe, liveBlocked } = require('./_stripe');
const guard = require('./_guard'); // card-testing brakes (Dec 29 2026)

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_CENTS = guard.MIN_GIFT_CENTS, MAX_CENTS = 2500000; // $5 to $25,000 a month

function buildSubscription({ amount, email, name, coverFees, giftCard }) {
  const gift = Math.round(amount);
  const fee = coverFees === true ? fees.feeCentsFor(gift) : 0;
  const total = gift + fee;
  const declined = giftCard === false;
  const metadata = {
    type: 'donation', recurring: 'monthly', program: 'monthly_gift',
    gift_cents: String(gift), fee_covered_cents: String(fee), total_cents: String(total), cover_fees: fee ? 'true' : 'false',
    aog_declined: declined ? 'true' : 'false', // The Open Gift: card once cumulative monthly gifts reach $1,000 (unless declined)
    donor_name: String(name || '').slice(0, 200), donor_email: String(email || '').slice(0, 200),
  };
  if (fee) metadata.fee_rate = +(fees.STRIPE_CARD_FEE.pct * 100).toFixed(3) + '% + ' + fees.STRIPE_CARD_FEE.fixedCents + 'c';
  return {
    gift, fee, total, metadata,
    params: {
      items: [{ price_data: { currency: 'usd', product: monthly.PRODUCT_ID, unit_amount: total, recurring: { interval: 'month' } } }],
      payment_behavior: 'default_incomplete',
      payment_settings: { save_default_payment_method: 'on_subscription', payment_method_types: ['card'] },
      description: monthly.description(total, fee, declined),
      metadata,
      expand: ['latest_invoice.payment_intent'],
    },
  };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).send('Method Not Allowed');
  try {
    let body = req.body;
    if (typeof body === 'string') body = JSON.parse(body || '{}');
    const { amount, email, name, coverFees, giftCard } = body || {};
    const em = String(email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(em)) return res.status(400).json({ error: 'Please enter a valid email address.' });
    if (!(amount >= MIN_CENTS) || amount > MAX_CENTS) return res.status(400).json({ error: amount < MIN_CENTS ? 'The minimum gift is $5.' : 'Invalid amount.' });

    const b = buildSubscription({ amount, email: em, name: String(name || '').trim(), coverFees, giftCard });
    if (req.query && req.query.dry === '1' && process.env.VERCEL_ENV !== 'production') return res.status(200).json({ dryRun: true, ...b });
    if (liveBlocked()) return res.status(403).json({ error: 'Preview site: live payments are turned off here. Nothing was charged.' });
    const g = await guard.check(req, body);
    if (!g.ok) { console.warn('[guard] blocked', g.reason); return res.status(g.status).json({ error: g.error }); }

    await monthly.ensureProduct();
    const customer = await stripe('POST', '/customers', {
      email: em, name: b.metadata.donor_name || undefined,
      description: 'Monthly donor (donate.openinvitational.org)',
      invoice_settings: { footer: b.params.description }, // the IRS wording prints on every monthly invoice and receipt
      metadata: { type: 'donation', recurring: 'monthly', source: 'donate.openinvitational.org', client_ip: g.ip || '' },
    });
    const sub = await stripe('POST', '/subscriptions', { customer: customer.id, ...b.params });
    const pi = sub.latest_invoice && sub.latest_invoice.payment_intent;
    if (!pi || !pi.client_secret) throw new Error('Could not start the monthly gift.');

    const origin = 'https://' + (req.headers['x-forwarded-host'] || req.headers.host || 'donate.openinvitational.org');
    let manageUrl = '';
    try { manageUrl = monthly.manageUrl(origin, customer.id, 7 * 24 * 3600); } catch (e) { console.error('[monthly] manage link', e.message); }
    return res.status(200).json({ clientSecret: pi.client_secret, subscription: sub.id, giftCents: b.gift, feeCents: b.fee, totalCents: b.total, manageUrl });
  } catch (err) {
    console.error('[monthly] create', err.message);
    return res.status(500).json({ error: err.message });
  }
};
module.exports.buildSubscription = buildSubscription;
