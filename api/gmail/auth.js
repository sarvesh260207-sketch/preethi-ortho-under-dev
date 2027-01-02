const { requiredEnv, REDIRECT_URI, makeOAuthState } = require('../_lib/gmail');
module.exports = function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).send('Method not allowed'); }
  try {
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', requiredEnv('GOOGLE_CLIENT_ID'));
    url.searchParams.set('redirect_uri', REDIRECT_URI);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send');
    url.searchParams.set('login_hint', 'preethiod2026@gmail.com');
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('include_granted_scopes', 'true');
    url.searchParams.set('state', makeOAuthState());
    return res.redirect(302, url.toString());
  } catch (error) {
    console.error('Gmail OAuth start failed:', error.message);
    return res.status(500).send('Gmail connection could not be started. Check the server configuration.');
  }
};