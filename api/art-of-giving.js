// Public: the Art of Giving rule and the card-fee rate for the donate page (so the page and the receipt read the same constant),
// plus whether the feature is wired on this deployment (no secrets returned).
const aog = require('./_art-of-giving');
const fees = require('./_fees');
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    everyUsd: aog.ART_OF_GIVING.everyUsd,
    cardUsd: aog.ART_OF_GIVING.cardUsd,
    fees: fees.STRIPE_CARD_FEE, // "cover the processing fees" rate (single source: api/_fees.js)
    configured: !!(process.env.DONATION_WEBHOOK_SECRET && aog.sharedSecret()),
    stripeMode: aog.keyMode(process.env.STRIPE_SECRET_KEY),
  });
};
