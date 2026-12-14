// "Manage a monthly gift": the donor types an email; if that email has a monthly gift, we EMAIL a signed portal link to it.
// The portal is never opened from an unverified email. The answer is the same whether or not a gift was found.
// Previews send only to MANAGE_TEST_TO (default ross.mccalla@openuniverse.org), never to the typed address.
const monthly = require('./_monthly');
const { stripe, listAll, isPreview } = require('./_stripe');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FROM = () => process.env.MANAGE_EMAIL_FROM || 'Open Invitational <info@openuniverse.org>';
const REPLY_TO = 'info@openinvitational.org';
const LIVE_STATUSES = ['active', 'past_due', 'unpaid', 'trialing'];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function emailHtml(links) {
  const rows = links.map((l) => `<p style="margin:0 0 14px"><a href="${esc(l.url)}" style="display:inline-block;background:#874d9e;color:#fff;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:999px">Manage your ${esc(l.amount)} monthly gift</a></p>`).join('');
  return `<div style="font-family:'Avenir Next',Avenir,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:#221e1f;max-width:520px">
<p style="font-size:20px;font-weight:700;margin:0 0 12px">Your monthly gift to Open Invitational</p>
<p style="margin:0 0 18px">Use the button below to update your card, see past receipts, or cancel. The link works for 24 hours.</p>
${rows}
<p style="margin:18px 0 0;color:#6b6567;font-size:13px">If you didn't ask for this, you can ignore this email; nothing changes.</p>
<p style="margin:12px 0 0;color:#6b6567;font-size:13px">Open Invitational is a program of Open Universe, a 501(c)(3) nonprofit (EIN 33-1595908). Questions: <a href="mailto:info@openinvitational.org" style="color:#874d9e">info@openinvitational.org</a></p></div>`;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).send('Method Not Allowed');
  let body = req.body;
  try { if (typeof body === 'string') body = JSON.parse(body || '{}'); } catch { body = {}; }
  const email = String((body && body.email) || '').trim().toLowerCase().slice(0, 200);
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
  const ok = { ok: true, message: "If there's a monthly gift under that email, a secure link to manage it is on its way." };
  try {
    const customers = await listAll('/customers', { email });
    const links = [];
    const origin = 'https://' + (req.headers['x-forwarded-host'] || req.headers.host || 'donate.openinvitational.org');
    for (const c of customers.slice(0, 10)) {
      const subs = await listAll('/subscriptions', { customer: c.id, status: 'all' });
      const live = subs.filter((s) => monthly.isMonthlyDonation(s.metadata) && LIVE_STATUSES.includes(s.status));
      if (!live.length) continue;
      const cents = live.reduce((a, s) => a + ((s.items && s.items.data[0] && s.items.data[0].price && s.items.data[0].price.unit_amount) || 0), 0);
      links.push({ url: monthly.manageUrl(origin, c.id, 24 * 3600), amount: '$' + (cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 }) });
    }
    if (!links.length) return res.status(200).json(ok);
    const key = process.env.RESEND_API_KEY;
    if (!key) { console.error('[manage-request] RESEND_API_KEY not set'); return res.status(200).json(ok); }
    const testTo = isPreview() ? (process.env.MANAGE_TEST_TO || 'ross.mccalla@openuniverse.org') : '';
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: FROM(), to: [testTo || email], reply_to: REPLY_TO,
        subject: (testTo ? `[TEST to ${email}] ` : '') + 'Manage your monthly gift to Open Invitational',
        html: emailHtml(links),
        text: 'Manage your monthly gift to Open Invitational (link works for 24 hours):\n' + links.map((l) => `${l.amount}/month: ${l.url}`).join('\n') + '\n\nIf you did not ask for this, ignore this email.',
        tags: [{ name: 'type', value: 'monthly_manage_link' }],
      }),
    });
    if (!r.ok) console.error('[manage-request] resend', r.status, (await r.text()).slice(0, 200));
    return res.status(200).json(ok);
  } catch (e) {
    console.error('[manage-request]', e.message);
    return res.status(200).json(ok);
  }
};
