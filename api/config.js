// Public: which Stripe publishable key this deployment uses (TEST on previews that hold test keys, live otherwise).
const { publishableKey, keyMode, secretKey } = require('./_stripe');
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ publishableKey: publishableKey(), stripeMode: keyMode(secretKey()) });
};
