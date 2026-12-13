// Stripe webhook for the Open Universe DONATION account.
// Endpoint: https://donate.openinvitational.org/api/stripe-webhook (donate.openinvitational.com/api/* still served, not redirected)   Event: payment_intent.succeeded
// The Open Gift: a succeeded donation whose metadata carries aog_card_cents gets its Open Invitational gift card
// issued by openinvitational.org (signed request, AOG_SHARED_SECRET). openinvitational.org is idempotent per payment,
// so Stripe retries (any non-2xx here) can never issue a second card.
// Env: DONATION_WEBHOOK_SECRET (whsec_ of this endpoint), AOG_SHARED_SECRET, AOG_ISSUE_URL (optional; default openinvitational.org).
const aog = require('./_art-of-giving');
const sms = require('./_sms');

// Team text for a succeeded donation (Ross, Dec 13 2026). Sent only on paths that answer Stripe 200, so a Stripe retry
// (after a 5xx) texts once, when it finally succeeds. Awaited with a short timeout; never changes the response.
async function donationSms(pi, md, extra) {
  const amount = Math.round(Number(pi.amount_received || pi.amount) || 0);
  const name = (md.donor_name || '').trim() || 'Anonymous';
  await sms.sendAlertSms(`OI donation: ${sms.usd(amount)} from ${name}${extra || ''}.`).catch(() => {});
}

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).send('Method Not Allowed');
  let event;
  try {
    const raw = await readRaw(req);
    event = aog.verifyStripe(raw, req.headers['stripe-signature'], process.env.DONATION_WEBHOOK_SECRET);
  } catch (e) {
    return res.status(e.status || 400).json({ error: e.message });
  }

  if (event.type !== 'payment_intent.succeeded') return res.status(200).json({ received: true, skipped: event.type });
  const pi = (event.data && event.data.object) || {};
  const md = pi.metadata || {};
  if (md.type !== 'donation') return res.status(200).json({ received: true, skipped: 'not a donation' });
  const card = Math.round(Number(md.aog_card_cents) || 0);
  if (pi.status !== 'succeeded') return res.status(200).json({ received: true, skipped: 'not succeeded' });
  if (!card) { await donationSms(pi, md); return res.status(200).json({ received: true, skipped: md.aog_declined ? 'card declined by donor' : 'under The Open Gift minimum' }); }
  if (!aog.sharedSecret()) return res.status(500).json({ error: 'AOG_SHARED_SECRET not set' });

  const amount = Math.round(Number(pi.amount_received || pi.amount) || 0);
  // Use the card promised when the payment was created; never more than the rule allows for the amount actually received.
  const cardCents = Math.min(card, aog.cardCentsFor(amount)) || 0;
  if (!cardCents) { await donationSms(pi, md); return res.status(200).json({ received: true, skipped: 'amount received below the minimum' }); }
  const body = JSON.stringify({
    paymentIntent: pi.id,
    amountCents: amount,
    giftCents: Math.round(Number(md.gift_cents) || amount),
    feeCoveredCents: Math.round(Number(md.fee_covered_cents) || 0),
    cardCents,
    deductibleCents: amount - cardCents,
    livemode: !!pi.livemode,
    donor: { name: md.donor_name || '', email: md.donor_email || pi.receipt_email || '' },
    donatedAt: new Date((pi.created || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
  });
  const { t, sig } = aog.sign(body);
  try {
    const r = await fetch(aog.issueUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-aog-timestamp': String(t), 'x-aog-signature': sig },
      body,
      signal: AbortSignal.timeout(45000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.error('[art-of-giving] issue failed', r.status, j && j.error);
      return res.status(502).json({ error: 'gift card not issued yet', status: r.status, detail: j && j.error }); // Stripe retries
    }
    await donationSms(pi, md, ` (Open Gift card ${sms.usd(cardCents)})`);
    return res.status(200).json({ received: true, giftCard: j });
  } catch (e) {
    console.error('[art-of-giving] issue error', e.message);
    return res.status(502).json({ error: e.message });
  }
};
module.exports.config = { api: { bodyParser: false } };
