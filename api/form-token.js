// Short-lived signed token the donate page needs before it can start a payment (see api/_guard.js).
const { issueToken } = require('./_guard');
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ token: issueToken(req) });
};
