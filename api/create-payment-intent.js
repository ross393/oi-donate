// Vercel serverless function: creates a Stripe PaymentIntent for the
// on-page Stripe Elements card form. Ported from netlify/functions/create-payment-intent.js.
// The Open Gift (Dec 2026): gifts of $1,000+ earn an Open Invitational gift card ($150 per full $1,000, see
// api/_art-of-giving.js) unless the donor declines it. The receipt wording (PaymentIntent description) then states the
// card's value and the deductible portion; the card itself is issued by api/stripe-webhook.js once the payment succeeds.
const aog = require('./_art-of-giving');
const fees = require('./_fees');
const stripeCfg = require('./_stripe');
const guard = require('./_guard'); // card-testing brakes (Dec 29 2026) // previews use the Stripe TEST keys when set (never a live charge on a preview)
// Cover the fees (Dec 2026): the page sends the GIFT in `amount` and `coverFees`; the fee is computed HERE (never trusted
// from the browser) and added to the charge. The Open Gift card is computed on the gift BEFORE the fee, so the fee can
// never push a donor into a higher card tier. Deductible = total charged - card value.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function buildParams({ amount, email, name, giftCard, coverFees }) {
  const gift = Math.round(amount);
  const fee = coverFees === true ? fees.feeCentsFor(gift) : 0;
  const total = gift + fee;
  const card = giftCard === false ? 0 : aog.cardCentsFor(gift); // on the gift, never on gift + fee
  const p = {
    amount: String(total),
    currency: 'usd',
    description: aog.description(total, card, { feeCents: fee }),
    statement_descriptor_suffix: 'DONATION', // shows as "OU* DONATION"
    metadata: {
      type: 'donation',
      gift_cents: String(gift),
      fee_covered_cents: String(fee),
      total_cents: String(total),
      cover_fees: fee ? 'true' : 'false',
    },
  };
  if (fee) p.metadata.fee_rate = +(fees.STRIPE_CARD_FEE.pct * 100).toFixed(3) + '% + ' + fees.STRIPE_CARD_FEE.fixedCents + 'c';
  if (email) p.receipt_email = email;
  if (name) p.metadata.donor_name = String(name).slice(0, 200);
  if (email) p.metadata.donor_email = String(email).slice(0, 200);
  if (card) {
    p.metadata.program = 'art_of_giving';
    p.metadata.aog_card_cents = String(card);
    p.metadata.aog_deductible_cents = String(total - card);
  } else if (aog.cardCentsFor(gift)) {
    p.metadata.aog_declined = 'true'; // qualified, donor chose the full deduction instead
  }
  return p;
}

function encode(params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v && typeof v === 'object') for (const [kk, vv] of Object.entries(v)) q.append(`${k}[${kk}]`, String(vv));
    else q.append(k, String(v));
  }
  return q.toString();
}

module.exports = async (req, res) => {
  Object.entries(CORS).forEach(([k, v]) => res.setHeader(k, v));

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).send('Method Not Allowed');

  try {
    let body = req.body;
    if (typeof body === 'string') body = JSON.parse(body || '{}');
    const { amount, email, name, giftCard, coverFees } = body || {};

    if (!amount || amount < guard.MIN_GIFT_CENTS) {
      return res.status(400).json({ error: 'The minimum gift is $5.' });
    }

    const params = buildParams({ amount, email, name, giftCard, coverFees });
    if (!(req.query && req.query.dry === '1' && process.env.VERCEL_ENV !== 'production')) {
      const g = await guard.check(req, body);
      if (!g.ok) { console.warn('[guard] blocked', g.reason); return res.status(g.status).json({ error: g.error }); }
      if (g.ip) params.metadata.client_ip = g.ip;
    }

    // Preview-only dry run: return the params without calling Stripe (used by The Open Gift test).
    if (req.query && req.query.dry === '1' && process.env.VERCEL_ENV !== 'production') {
      return res.status(200).json({ dryRun: true, params });
    }

    const secretKey = stripeCfg.secretKey();
    // Safety: a Vercel PREVIEW never makes a live charge (the Preview env holds the live donation key too).
    if (stripeCfg.liveBlocked()) {
      return res.status(403).json({ error: 'Preview site: live payments are turned off here. Nothing was charged.' });
    }
    const response = await fetch('https://api.stripe.com/v1/payment_intents', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + secretKey,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: encode(params),
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error((data.error && data.error.message) || 'Stripe error');
    }

    return res.status(200).json({ clientSecret: data.client_secret, giftCardCents: Number(params.metadata.aog_card_cents || 0), giftCents: Number(params.metadata.gift_cents), feeCents: Number(params.metadata.fee_covered_cents), totalCents: Number(params.amount) });
  } catch (err) {
    console.error('Error:', err);
    return res.status(500).json({ error: err.message });
  }
};
module.exports.buildParams = buildParams;
