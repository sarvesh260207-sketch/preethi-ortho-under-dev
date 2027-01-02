const { ADMIN_EMAIL, requiredEnv, REDIRECT_URI, verifyOAuthState, storeRefreshToken, getRefreshToken } = require('../../_lib/gmail');
function page(res, status, heading, message) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
  res.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Preethi Ortho Gmail connection</title><body style="font:16px system-ui,sans-serif;max-width:620px;margin:12vh auto;padding:24px;color:#17345f"><h1>' + heading + '</h1><p>' + message + '</p><p><a href="/">Return to Preethi Ortho</a></p></body></html>');
}
module.exports = async function handler(req, res) {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return page(res, 405, 'Method not allowed', 'Please restart the Gmail connection from the clinic setup link.'); }
  try {
    if (req.query.error) return page(res, 400, 'Gmail access was not granted', 'The clinic Gmail connection was cancelled. You can restart the connection when ready.');
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    if (!code || !verifyOAuthState(state)) return page(res, 400, 'Connection could not be verified', 'The secure sign-in check failed or expired. Restart the Gmail connection and try again.');
    const form = new URLSearchParams({
      code, client_id: requiredEnv('GOOGLE_CLIENT_ID'), client_secret: requiredEnv('GOOGLE_CLIENT_SECRET'),
      redirect_uri: REDIRECT_URI, grant_type: 'authorization_code'
    });
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString()
    });
    const tokens = await response.json().catch(() => ({}));
    if (!response.ok || !tokens.access_token) {
      console.error('Google OAuth code exchange failed:', tokens.error || response.status);
      return page(res, 502, 'Google connection failed', 'Google did not complete the authorization. Restart the connection and try again.');
    }
    if (!tokens.id_token) return page(res, 403, 'Wrong Google account', 'Please connect using the clinic Gmail account only.');
    const identityUrl = new URL('https://oauth2.googleapis.com/tokeninfo');
    identityUrl.searchParams.set('id_token', tokens.id_token);
    const identityResponse = await fetch(identityUrl.toString());
    const identity = await identityResponse.json().catch(() => ({}));
    if (!identityResponse.ok || identity.aud !== requiredEnv('GOOGLE_CLIENT_ID') ||
        String(identity.email || '').toLowerCase() !== ADMIN_EMAIL ||
        String(identity.email_verified) !== 'true') {
      return page(res, 403, 'Wrong Google account', 'Please connect using the clinic Gmail account (' + ADMIN_EMAIL + ') only. No token was saved.');
    }

    if (tokens.refresh_token) await storeRefreshToken(tokens.refresh_token);
    else if (!(await getRefreshToken())) return page(res, 502, 'Gmail connection incomplete', 'Google did not provide a reusable refresh token. Restart the connection and approve access again.');
    return page(res, 200, 'Gmail connected successfully', 'The verified clinic Gmail account (' + ADMIN_EMAIL + ') has been connected to the appointment email service. Its refresh token is encrypted before storage and is never displayed in this browser.');
  } catch (error) {
    console.error('Gmail OAuth callback failed:', error.message);
    return page(res, 500, 'Gmail connection could not be saved', 'The secure connection could not be stored. Please retry or contact the site administrator.');
  }
};