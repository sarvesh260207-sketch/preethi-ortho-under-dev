const { allowedOrigin, json, refreshAccessToken } = require('../_lib/gmail');
module.exports = async function handler(req, res) {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return json(res, 405, { status: 'error', message: 'Method not allowed.' }); }
  if (req.headers.origin && !allowedOrigin(req.headers.origin)) return json(res, 403, { status: 'error', message: 'Origin not allowed.' });
  try {
    await refreshAccessToken();
    return json(res, 200, { status: 'success', connected: true, provider: 'Gmail API' });
  } catch (error) {
    return json(res, 503, { status: 'error', connected: false, message: error.message });
  }
};