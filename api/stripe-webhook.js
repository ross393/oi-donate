// Stripe webhook for the Open Universe DONATION account.
// Endpoint: https://donate.openinvitational.org/api/stripe-webhook (donate.openinvitational.com/api/* still served, not redirected)
// Events: payment_intent.succeeded (one-time gifts), invoice.paid (monthly gifts), customer.subscription.deleted (monthly cancel alert)
// The Open Gift: a succeeded donation whose metadata carries aog_card_cents gets its Open Invitational gift card
// issued by openinvitational.org (signed request, AOG_SHARED_SECRET). openinvitational.org is idempotent per payment,
// so Stripe retries (any non-2xx here) can never issue a second card.
// Env: DONATION_WEBHOOK_SECRET (whsec_ of this endpoint), AOG_SHARED_SECRET, AOG_ISSUE_URL (optional; default openinvitational.org).
const aog = require('./_art-of-giving');
const sms = require('./_sms');
const monthly = require('./_monthly');
const { stripe, listAll } = require('./_stripe');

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

  if (event.type === 'invoice.paid') return monthlyInvoicePaid(event, res);
  if (event.type === 'customer.subscription.deleted') return monthlyCancelled(event, res);
  if (event.type !== 'payment_intent.succeeded') return res.status(200).json({ received: true, skipped: event.type });
  const pi = (event.data && event.data.object) || {};
  const md = pi.metadata || {};
  // Monthly gifts are handled on invoice.paid. A subscription invoice's PaymentIntent carries no donation metadata, but
  // skip anything tied to an invoice or marked recurring anyway, so a monthly payment can never issue a card twice.
  if (pi.invoice || md.recurring) return res.status(200).json({ received: true, skipped: 'monthly gift (handled on invoice.paid)' });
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

// ── Monthly gifts ──
// The Open Gift for monthly donors: one card per FULL $1,000 of cumulative monthly gifts (the gift before any covered fee),
// counted per Stripe customer (each monthly signup has its own customer). The blocks crossed by THIS invoice are computed
// from all of the customer's paid donation invoices up to and including it, so retries and out-of-order deliveries give
// the same answer; each block's card has a fixed reference, so openinvitational.org never issues it twice.
const subMetaOf = (inv) => (inv.subscription_details && inv.subscription_details.metadata) || (inv.parent && inv.parent.subscription_details && inv.parent.subscription_details.metadata) || {};
const giftOf = (inv) => { const m = subMetaOf(inv); const paid = Math.round(Number(inv.amount_paid) || 0); const g = Math.round(Number(m.gift_cents) || paid); return Math.max(0, Math.min(g, paid)); };
const order = (a, b) => (a.created - b.created) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

async function issueCard(payload) {
  const body = JSON.stringify(payload);
  const { t, sig } = aog.sign(body);
  const r = await fetch(aog.issueUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-aog-timestamp': String(t), 'x-aog-signature': sig },
    body, signal: AbortSignal.timeout(45000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error((j && j.error) || 'gift card not issued'), { status: r.status });
  return j;
}

async function monthlyInvoicePaid(event, res) {
  const evInv = (event.data && event.data.object) || {};
  if (!evInv.id) return res.status(200).json({ received: true, skipped: 'no invoice' });
  let inv;
  try { inv = await stripe('GET', '/invoices/' + evInv.id, { expand: ['subscription'] }); }
  catch (e) { console.error('[monthly] invoice fetch', e.message); return res.status(502).json({ error: 'could not read invoice' }); }
  const sub = inv.subscription && typeof inv.subscription === 'object' ? inv.subscription : null;
  const md = (sub && sub.metadata) || subMetaOf(inv);
  if (!monthly.isMonthlyDonation(md)) return res.status(200).json({ received: true, skipped: 'not a monthly donation' });
  if (inv.status !== 'paid' || !(inv.amount_paid > 0)) return res.status(200).json({ received: true, skipped: 'nothing paid' });
  const smsText = `OI monthly donation: ${sms.usd(inv.amount_paid)} from ${(md.donor_name || '').trim() || 'Anonymous'}`;
  if (md.aog_declined === 'true') { await sms.sendAlertSms(smsText + '.').catch(() => {}); return res.status(200).json({ received: true, skipped: 'card declined by donor' }); }

  let cards = [], total = 0, blocks = [0, 0];
  try {
    const paid = (await listAll('/invoices', { customer: inv.customer, status: 'paid' }))
      .filter((i) => i.id === inv.id || monthly.isMonthlyDonation(subMetaOf(i)));
    if (!paid.some((i) => i.id === inv.id)) paid.push(inv);
    paid.sort(order);
    const upTo = paid.filter((i) => order(i, inv) <= 0);
    total = upTo.reduce((a, i) => a + (i.id === inv.id ? Math.min(Math.round(Number(md.gift_cents) || inv.amount_paid), inv.amount_paid) : giftOf(i)), 0);
    const thisGift = Math.min(Math.round(Number(md.gift_cents) || inv.amount_paid), inv.amount_paid);
    const every = aog.ART_OF_GIVING.everyUsd * 100, card = aog.ART_OF_GIVING.cardUsd * 100;
    blocks = [Math.floor((total - thisGift) / every), Math.floor(total / every)];
    const email = md.donor_email || inv.customer_email || '';
    for (let k = blocks[0] + 1; k <= blocks[1]; k++) {
      const ref = `pi_oimonthly_${String(inv.customer).replace(/[^A-Za-z0-9]/g, '')}_${k}`; // fixed per customer + $1,000 block
      cards.push(await issueCard({
        paymentIntent: ref, amountCents: every, giftCents: every, feeCoveredCents: 0, cardCents: card, deductibleCents: every - card,
        livemode: !!inv.livemode, donor: { name: md.donor_name || inv.customer_name || '', email },
        donatedAt: new Date(((inv.status_transitions && inv.status_transitions.paid_at) || inv.created) * 1000).toISOString(),
        monthly: { customer: inv.customer, invoice: inv.id, block: k, cumulativeGiftCents: total },
      }));
    }
  } catch (e) {
    console.error('[monthly] open gift', e.message);
    return res.status(502).json({ error: 'gift card not issued yet', detail: e.message }); // Stripe retries; cards are idempotent
  }
  await sms.sendAlertSms(smsText + (cards.length ? ` (Open Gift card ${sms.usd(cards.length * aog.ART_OF_GIVING.cardUsd * 100)})` : '') + '.').catch(() => {});
  return res.status(200).json({ received: true, monthly: true, cumulativeGiftCents: total, blocks, giftCards: cards });
}

async function monthlyCancelled(event, res) {
  const sub = (event.data && event.data.object) || {};
  const md = sub.metadata || {};
  if (!monthly.isMonthlyDonation(md)) return res.status(200).json({ received: true, skipped: 'not a monthly donation' });
  const amt = sub.items && sub.items.data && sub.items.data[0] && sub.items.data[0].price ? sub.items.data[0].price.unit_amount : Number(md.total_cents) || 0;
  await sms.sendAlertSms(`OI monthly gift cancelled: ${sms.usd(amt)}/month from ${(md.donor_name || '').trim() || 'Anonymous'}.`).catch(() => {});
  return res.status(200).json({ received: true, cancelled: sub.id });
}

module.exports.config = { api: { bodyParser: false } };
