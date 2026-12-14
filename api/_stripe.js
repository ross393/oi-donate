// Stripe helpers for the donate site (Open Universe DONATION account).
// Keys: production uses STRIPE_SECRET_KEY (live). A Vercel PREVIEW uses STRIPE_TEST_SECRET_KEY + STRIPE_TEST_PUBLISHABLE_KEY
// (Stripe TEST mode) when they are set, so previews can be tested end to end; a preview never makes a live charge.
// Requests are pinned to one Stripe API version so object shapes (invoice.payment_intent, invoice.subscription) are stable.
const LIVE_PK = 'pk_live_51TZYSB0R1ivhFbTaKd6mfiJrrsmVKxkA9m19xcWMdGKKhLjvWW3VF8SvicB0FEsraIaTaADj5vLWHnBvVIR5KbFm00X9a5Xery';
const API_VERSION = '2024-06-20';

const isPreview = () => process.env.VERCEL_ENV !== 'production';
const testKey = () => (isPreview() && /^(sk|rk)_test_/.test(process.env.STRIPE_TEST_SECRET_KEY || '') ? process.env.STRIPE_TEST_SECRET_KEY : '');
/** The secret key this deployment charges with. */
const secretKey = () => testKey() || process.env.STRIPE_SECRET_KEY || '';
const publishableKey = () => (testKey() && /^pk_test_/.test(process.env.STRIPE_TEST_PUBLISHABLE_KEY || '') ? process.env.STRIPE_TEST_PUBLISHABLE_KEY : LIVE_PK);
const keyMode = (k) => (/^(sk|rk)_live_/.test(k || '') ? 'live' : /^(sk|rk)_test_/.test(k || '') ? 'test' : 'none');
/** True when this request may not charge (a preview holding only the live key). */
const liveBlocked = () => isPreview() && keyMode(secretKey()) === 'live';

/** Form-encode nested params the way Stripe expects (a[b][0][c]=v). */
function encode(obj, prefix, q = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => (x && typeof x === 'object' ? encode(x, `${key}[${i}]`, q) : q.append(`${key}[]`, String(x))));
    else if (typeof v === 'object') encode(v, key, q);
    else q.append(key, String(v));
  }
  return q;
}

/** Call the Stripe API. Throws an Error with .status and .stripe on failure. */
async function stripe(method, path, params, { key = secretKey(), idem } = {}) {
  let url = 'https://api.stripe.com/v1' + path;
  const init = { method, headers: { Authorization: 'Bearer ' + key, 'Stripe-Version': API_VERSION } };
  if (params && method === 'GET') url += (url.includes('?') ? '&' : '?') + encode(params).toString();
  else if (params) { init.headers['Content-Type'] = 'application/x-www-form-urlencoded'; init.body = encode(params).toString(); }
  if (idem) init.headers['Idempotency-Key'] = idem;
  const r = await fetch(url, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error((j.error && j.error.message) || 'Stripe error ' + r.status), { status: r.status, stripe: j.error });
  return j;
}

/** All pages of a Stripe list. */
async function listAll(path, params = {}, opts) {
  const out = []; let starting_after;
  for (let i = 0; i < 20; i++) {
    const j = await stripe('GET', path, { limit: 100, ...params, ...(starting_after ? { starting_after } : {}) }, opts);
    out.push(...(j.data || []));
    if (!j.has_more || !j.data.length) break;
    starting_after = j.data[j.data.length - 1].id;
  }
  return out;
}

module.exports = { LIVE_PK, API_VERSION, isPreview, secretKey, publishableKey, keyMode, liveBlocked, encode, stripe, listAll };
