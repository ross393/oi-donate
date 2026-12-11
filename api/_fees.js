// "Cover the card processing fees" (Dec 2026). THE RATE LIVES HERE, IN ONE CONSTANT.
// The donate page reads it through GET /api/art-of-giving (field `fees`); the PaymentIntent amount uses it server-side.
// Stripe US card pricing: 2.9% + 30¢. Gross-up so the net after Stripe's fee equals the gift:
//   total = (gift + fixed) / (1 - pct), rounded to the cent;  fee = total - gift.
// The fee the donor adds is part of the donation (the whole charge is the donation).
const STRIPE_CARD_FEE = { pct: 0.029, fixedCents: 30 };

/** Fee (cents) to add so the gift (cents) arrives in full. */
function feeCentsFor(giftCents) {
  const g = Math.round(Number(giftCents) || 0);
  if (g <= 0) return 0;
  const total = Math.round((g + STRIPE_CARD_FEE.fixedCents) / (1 - STRIPE_CARD_FEE.pct));
  return total - g;
}

module.exports = { STRIPE_CARD_FEE, feeCentsFor };
