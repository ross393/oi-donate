// Vercel serverless function: creates a Stripe PaymentIntent for the
// on-page Stripe Elements card form. Ported from netlify/functions/create-payment-intent.js.
// The Art of Giving (Dec 2026): gifts of $1,000+ earn an Open Invitational gift card ($150 per full $1,000, see
// api/_art-of-giving.js) unless the donor declines it. The receipt wording (PaymentIntent description) then states the
// card's value and the deductible portion; the card itself is issued by api/stripe-webhook.js once the payment succeeds.
const aog = require('./_art-of-giving');

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function buildParams({ amount, email, name, giftCard }) {
  const cents = Math.round(amount);
  const card = giftCard === false ? 0 : aog.cardCentsFor(cents);
  const p = {
    amount: String(cents),
    currency: 'usd',
    description: aog.description(cents, card),
    statement_descriptor_suffix: 'DONATION', // shows as "OU* DONATION"
    metadata: { type: 'donation' },
  };
  if (email) p.receipt_email = email;
  if (name) p.metadata.donor_name = String(name).slice(0, 200);
  if (email) p.metadata.donor_email = String(email).slice(0, 200);
  if (card) {
    p.metadata.program = 'art_of_giving';
    p.metadata.aog_card_cents = String(card);
    p.metadata.aog_deductible_cents = String(cents - card);
  } else if (aog.cardCentsFor(cents)) {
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
    const { amount, email, name, giftCard } = body || {};

    if (!amount || amount < 100) {
      return res.status(400).json({ error: 'Invalid amount.' });
    }

    const params = buildParams({ amount, email, name, giftCard });

    // Preview-only dry run: return the params without calling Stripe (used by the Art of Giving test).
    if (req.query && req.query.dry === '1' && process.env.VERCEL_ENV !== 'production') {
      return res.status(200).json({ dryRun: true, params });
    }

    const secretKey = process.env.STRIPE_SECRET_KEY;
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

    return res.status(200).json({ clientSecret: data.client_secret, giftCardCents: Number(params.metadata.aog_card_cents || 0) });
  } catch (err) {
    console.error('Error:', err);
    return res.status(500).json({ error: err.message });
  }
};
module.exports.buildParams = buildParams;
