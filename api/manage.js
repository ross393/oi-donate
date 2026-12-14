// Opens the Stripe customer portal for a signed, unexpired manage link (from the thank-you screen or the emailed link).
const monthly = require('./_monthly');
const { stripe } = require('./_stripe');
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const cus = monthly.readToken(req.query && req.query.t);
  if (!cus) { res.statusCode = 302; res.setHeader('Location', '/?manage=expired#manage'); return res.end(); }
  try {
    const cfg = await monthly.ensurePortalConfig();
    const origin = 'https://' + (req.headers['x-forwarded-host'] || req.headers.host || 'donate.openinvitational.org');
    const s = await stripe('POST', '/billing_portal/sessions', { customer: cus, configuration: cfg.id, return_url: origin + '/' });
    res.statusCode = 302; res.setHeader('Location', s.url); return res.end();
  } catch (e) {
    console.error('[manage]', e.message);
    res.statusCode = 302; res.setHeader('Location', '/?manage=error#manage'); return res.end();
  }
};
