// "The Art of Giving" (Dec 2026, Ross approved): each FULL $1,000 given earns a $150 Open Invitational e-gift card as a
// thank-you benefit. Under $1,000 earns no card. $2,500 -> $300 card. The card never expires.
// THE RULE LIVES HERE, IN ONE CONSTANT. The donate page, the Stripe receipt wording and the card amount all read it.
// (openinvitational.org issues whatever amount this site signs for, capped at 20% of the gift.)
const crypto = require('crypto');

const ART_OF_GIVING = { everyUsd: 1000, cardUsd: 150 };

const EIN = '33-1595908';
const DESCRIPTION_NO_BENEFIT =
  'Tax-deductible donation to Open Universe Inc., a 501(c)(3) (EIN ' + EIN + '). ' +
  'No goods or services were provided in exchange for this contribution.';

const usd = (cents) => {
  const c = Math.round(Number(cents) || 0);
  return '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });
};

/** Card value (cents) a gift earns: $150 for each full $1,000. */
function cardCentsFor(amountCents) {
  const blocks = Math.floor((Number(amountCents) || 0) / (ART_OF_GIVING.everyUsd * 100));
  return blocks > 0 ? blocks * ART_OF_GIVING.cardUsd * 100 : 0;
}

/** The receipt sentence Ross approved, with this gift's numbers. */
function receiptLine(amountCents, cardCents) {
  return 'The ' + usd(cardCents) + ' gift card is a thank-you benefit; the tax-deductible portion of your ' +
    usd(amountCents) + ' gift is ' + usd(amountCents - cardCents) + '.';
}

/** "Gift $1,000 + $30.18 added to cover card processing fees = $1,030.18 donated." (empty when no fee was added) */
function feeLine(giftCents, feeCents) {
  if (!feeCents) return '';
  return 'Gift ' + usd(giftCents) + ' + ' + usd(feeCents) + ' added to cover card processing fees = ' +
    usd(giftCents + feeCents) + ' donated.';
}

/**
 * PaymentIntent description (it prints on Stripe's emailed receipt).
 * totalCents = everything charged (gift + any fee the donor chose to cover; all of it is the donation).
 * cardCents  = Art of Giving card value (computed on the gift BEFORE the fee). Deductible = total - card.
 */
function description(totalCents, cardCents, opts = {}) {
  const fee = Math.round(Number(opts.feeCents) || 0);
  const gift = fee ? totalCents - fee : totalCents;
  const fl = feeLine(gift, fee);
  if (!cardCents) {
    return fl ? 'Tax-deductible donation to Open Universe Inc., a 501(c)(3) (EIN ' + EIN + '). ' + fl +
      ' No goods or services were provided in exchange for this contribution.' : DESCRIPTION_NO_BENEFIT;
  }
  return 'Donation to Open Universe Inc., a 501(c)(3) (EIN ' + EIN + '). ' + (fl ? fl + ' ' : '') + receiptLine(totalCents, cardCents) +
    ' The Art of Giving: your Open Invitational gift card is emailed to you separately and never expires.';
}

/** Where to ask openinvitational.org for the card, and the shared secret both sides hold. */
const issueUrl = () => process.env.AOG_ISSUE_URL || 'https://openinvitational.org/api/giftcards/donation';
const sharedSecret = () => process.env.AOG_SHARED_SECRET || '';

function sign(raw, t = Math.floor(Date.now() / 1000)) {
  return { t, sig: crypto.createHmac('sha256', sharedSecret()).update(t + '.' + raw, 'utf8').digest('hex') };
}

/** Verify a Stripe-Signature header (v1, HMAC-SHA256 of "<t>.<raw>"). Returns the event or throws. */
function verifyStripe(raw, header, secret, tolerance = 300) {
  if (!secret) throw Object.assign(new Error('Webhook secret not configured'), { status: 500 });
  const parts = String(header || '').split(',').map((p) => p.trim().split('='));
  const t = Number((parts.find(([k]) => k === 't') || [])[1]);
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!t || !sigs.length) throw Object.assign(new Error('Bad signature header'), { status: 400 });
  if (Math.abs(Math.floor(Date.now() / 1000) - t) > tolerance) throw Object.assign(new Error('Signature too old'), { status: 400 });
  const want = Buffer.from(crypto.createHmac('sha256', secret).update(t + '.' + raw, 'utf8').digest('hex'));
  const ok = sigs.some((s) => { const b = Buffer.from(String(s)); return b.length === want.length && crypto.timingSafeEqual(b, want); });
  if (!ok) throw Object.assign(new Error('Signature mismatch'), { status: 400 });
  return JSON.parse(raw);
}

const keyMode = (k) => (/^(sk|rk)_live_/.test(k || '') ? 'live' : /^(sk|rk)_test_/.test(k || '') ? 'test' : 'none');

module.exports = { ART_OF_GIVING, EIN, DESCRIPTION_NO_BENEFIT, usd, cardCentsFor, receiptLine, feeLine, description, issueUrl, sharedSecret, sign, verifyStripe, keyMode };
