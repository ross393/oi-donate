// Card-testing brakes for the donate form (Dec 29 2026, after a card-testing burst: hundreds of $1.34 PaymentIntents
// from scripted clients, random EU/UA cards, "James Smith", openNN@gmail.com).
// Layers (the Vercel Firewall in front also rate-limits POST /api/create-* to 3 per IP per 10 min and challenges bots):
//  1. Minimum gift $5 (MIN_GIFT_CENTS).
//  2. Honeypot: the hidden "website" field must be empty.
//  3. Form token: the page fetches a short-lived signed token from /api/form-token after it loads (needs JavaScript);
//     a payment start without a valid token at least MIN_AGE seconds old is refused.
//  4. Per-IP and global caps, counted from Stripe itself (shared across all serverless instances): PaymentIntents and
//     monthly-donor customers created in the last 10 minutes carry metadata.client_ip.
const crypto = require('crypto');
const { stripe } = require('./_stripe');

const MIN_GIFT_CENTS = 500;            // $5
const WINDOW_S = 600;                  // 10 minutes
const PER_IP_MAX = 3;                  // payment starts per IP per window
const GLOBAL_MAX = 25;                 // payment starts per window across the whole site
const TOKEN_MIN_AGE_S = 3, TOKEN_MAX_AGE_S = 2 * 3600;

const secret = () => 'form-token:' + (process.env.MANAGE_LINK_SECRET || process.env.STRIPE_SECRET_KEY || '');
const sign = (s) => crypto.createHmac('sha256', secret()).update(s).digest('base64url');

function clientIp(req) {
  const h = req.headers || {};
  return String(h['x-real-ip'] || h['x-vercel-forwarded-for'] || (h['x-forwarded-for'] || '').split(',')[0] || '').trim().slice(0, 64);
}

function issueToken(req) {
  const p = Math.floor(Date.now() / 1000) + '.' + crypto.randomBytes(9).toString('base64url') + '.' + crypto.createHash('sha256').update(clientIp(req)).digest('base64url').slice(0, 10);
  return p + '.' + sign(p);
}

function tokenOk(tok, req) {
  const parts = String(tok || '').split('.');
  if (parts.length !== 4) return false;
  const p = parts.slice(0, 3).join('.');
  const want = sign(p);
  if (want.length !== parts[3].length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(parts[3]))) return false;
  const age = Math.floor(Date.now() / 1000) - Number(parts[0]);
  if (!(age >= TOKEN_MIN_AGE_S && age <= TOKEN_MAX_AGE_S)) return false;
  return true;
}

const reject = (status, error, reason) => ({ ok: false, status, error, reason });

/** Returns {ok:true, ip} or {ok:false, status, error, reason}. */
async function check(req, body) {
  const ip = clientIp(req);
  const b = body || {};
  if (b.website) return reject(400, 'Could not start the payment.', 'honeypot');
  if (!tokenOk(b.formToken, req)) return reject(400, 'Please reload the page and try again.', 'token');
  if (!(Number(b.amount) >= MIN_GIFT_CENTS)) return reject(400, 'The minimum gift is $5.', 'min');
  try {
    const since = Math.floor(Date.now() / 1000) - WINDOW_S;
    const [a, c] = await Promise.allSettled([
      stripe('GET', '/payment_intents', { limit: 100, 'created[gte]': since }),
      stripe('GET', '/customers', { limit: 100, 'created[gte]': since }),
    ]);
    if (a.status === 'rejected') console.error('[guard] payment_intents count failed', a.reason && a.reason.message);
    if (c.status === 'rejected') console.error('[guard] customers count failed', c.reason && c.reason.message);
    const pis = a.status === 'fulfilled' ? a.value : { data: [] }, custs = c.status === 'fulfilled' ? c.value : { data: [] };
    const all = (pis.data || []).filter((x) => !x.invoice); // monthly first-invoice PIs are counted through their customer
    const total = all.length + (custs.data || []).length;
    const fromIp = all.filter((x) => x.metadata && x.metadata.client_ip === ip).length
      + (custs.data || []).filter((x) => x.metadata && x.metadata.client_ip === ip).length;
    if (ip && fromIp >= PER_IP_MAX) return reject(429, 'Too many attempts. Please wait a few minutes and try again.', 'ip');
    if (total >= GLOBAL_MAX || pis.has_more) return reject(429, 'We are seeing unusual traffic. Please try again in a few minutes, or email info@openuniverse.org.', 'global');
  } catch (e) {
    console.error('[guard] stripe count failed (allowing)', e.message);
  }
  return { ok: true, ip };
}

module.exports = { check, issueToken, tokenOk, clientIp, MIN_GIFT_CENTS, WINDOW_S, PER_IP_MAX, GLOBAL_MAX };
