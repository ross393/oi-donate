// Team SMS alert for donations (Ross, Dec 13 2026). Same env vars as openinvitational.org lib/sms.js:
//   TWILIO_ACCOUNT_SID, TWILIO_API_KEY + TWILIO_API_SECRET (or TWILIO_AUTH_TOKEN), TWILIO_FROM,
//   ALERT_SMS_TO (comma-separated E.164 list; add a number to add a person), ALERT_SMS=off disables.
// Production only. Never throws and never delays the webhook more than ~6 s.
module.exports.sendAlertSms = async function sendAlertSms(body, kind = 'donation') {
  try {
    if (process.env.ALERT_SMS === 'off') return { ok: false, skipped: 'ALERT_SMS=off' };
    if (process.env.VERCEL_ENV !== 'production') return { ok: false, skipped: 'not production' };
    const sid = process.env.TWILIO_ACCOUNT_SID, from = process.env.TWILIO_FROM;
    const user = process.env.TWILIO_API_KEY || sid;
    const pass = process.env.TWILIO_API_KEY ? process.env.TWILIO_API_SECRET : process.env.TWILIO_AUTH_TOKEN;
    const to = (process.env.ALERT_SMS_TO || '').split(',').map((x) => x.trim()).filter((x) => /^\+\d{8,15}$/.test(x));
    if (!sid || !from || !user || !pass || !to.length) return { ok: false, skipped: 'Twilio env vars not set' };
    const auth = 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
    const text = String(body || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    const res = await Promise.all(to.map(async (n) => {
      try {
        const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
          method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ To: n, From: from, Body: text }), signal: AbortSignal.timeout(6000),
        });
        if (!r.ok) console.error(`[sms:${kind}]`, n.slice(-4), r.status, (await r.text()).slice(0, 200));
        return r.ok;
      } catch (e) { console.error(`[sms:${kind}]`, n.slice(-4), e.message); return false; }
    }));
    const sent = res.filter(Boolean).length;
    console.log(`[sms:${kind}] sent ${sent}/${res.length}`);
    return { ok: sent === res.length, sent };
  } catch (e) { console.error(`[sms:${kind}]`, e.message); return { ok: false, error: e.message }; }
};
module.exports.usd = (cents) => '$' + (Math.round(Number(cents) || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
