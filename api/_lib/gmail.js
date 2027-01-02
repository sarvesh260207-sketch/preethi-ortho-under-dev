const crypto = require('node:crypto');

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://vrlwpzbnnmkrfzvkfswc.supabase.co';
const REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI || 'https://preethi-ortho-final.vercel.app/api/gmail/oauth/callback';
const ADMIN_EMAIL = 'preethiod2026@gmail.com';
const CLINIC_NAME = 'Preethi Ortho and Diabetes Care';
const CLINIC_ADDRESS = '77, Radha Nagar Main Rd, Srinivasapuram, Chromepet, Tambaram, Tamil Nadu 600044';

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error('Server configuration is incomplete: ' + name);
  return value;
}
function encryptionKey() {
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(requiredEnv('GOOGLE_CLIENT_SECRET'), 'utf8'),
    Buffer.from(requiredEnv('GOOGLE_CLIENT_ID'), 'utf8'), Buffer.from('preethi-ortho-gmail-refresh-token-v1', 'utf8'), 32));
}
function encryptRefreshToken(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return { ciphertext: ciphertext.toString('base64url'), iv: iv.toString('base64url'), auth_tag: cipher.getAuthTag().toString('base64url') };
}
function decryptRefreshToken(record) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(record.iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(record.auth_tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(record.ciphertext, 'base64url')), decipher.final()]).toString('utf8');
}
function makeOAuthState() {
  const payload = Buffer.from(JSON.stringify({ created: Date.now(), nonce: crypto.randomBytes(18).toString('base64url') })).toString('base64url');
  const signature = crypto.createHmac('sha256', requiredEnv('GOOGLE_CLIENT_SECRET')).update(payload).digest('base64url');
  return payload + '.' + signature;
}
function verifyOAuthState(state) {
  if (typeof state !== 'string' || state.length > 2048) return false;
  const parts = state.split('.');
  if (parts.length !== 2) return false;
  const expected = crypto.createHmac('sha256', requiredEnv('GOOGLE_CLIENT_SECRET')).update(parts[0]).digest();
  let actual;
  try { actual = Buffer.from(parts[1], 'base64url'); } catch (_) { return false; }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    return Number.isFinite(payload.created) && Math.abs(Date.now() - payload.created) <= 600000 &&
      typeof payload.nonce === 'string' && payload.nonce.length >= 16;
  } catch (_) { return false; }
}
async function supabaseRpc(name, args) {
  const key = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
  const response = await fetch(SUPABASE_URL + '/rest/v1/rpc/' + name, {
    method: 'POST',
    // Supabase sb_secret_* keys are API keys, not JWTs: send only in apikey.
    headers: { apikey: key, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(args || {})
  });
  const raw = await response.text();
  if (!response.ok) {
    console.error('Supabase RPC failed:', name, response.status);
    throw new Error('Secure token storage is temporarily unavailable.');
  }
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (_) { return raw; }
}
async function storeRefreshToken(token) {
  const encrypted = encryptRefreshToken(token);
  await supabaseRpc('gmail_store_refresh_token', {
    p_ciphertext: encrypted.ciphertext, p_iv: encrypted.iv, p_auth_tag: encrypted.auth_tag
  });
}
async function getRefreshToken() {
  const rows = await supabaseRpc('gmail_get_refresh_token', {});
  if (!Array.isArray(rows) || !rows.length) return null;
  return decryptRefreshToken(rows[0]);
}
async function refreshAccessToken() {
  const refreshToken = await getRefreshToken();
  if (!refreshToken) throw new Error('Gmail has not been connected yet. Complete the Gmail connection step first.');
  const form = new URLSearchParams({
    client_id: requiredEnv('GOOGLE_CLIENT_ID'), client_secret: requiredEnv('GOOGLE_CLIENT_SECRET'),
    refresh_token: refreshToken, grant_type: 'refresh_token'
  });
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString()
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    console.error('Google token refresh failed:', data.error || response.status);
    throw new Error(data.error === 'invalid_grant'
      ? 'The Gmail connection has expired or been revoked. Reconnect the clinic Gmail account.'
      : 'Gmail authentication is temporarily unavailable.');
  }
  return data.access_token;
}
function safeText(value, maxLength) {
  return String(value == null ? '' : value).replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLength);
}
function validEmail(value) { return /^\S+@\S+\.\S+$/.test(String(value || '')); }
function encodedHeader(value) { return '=?UTF-8?B?' + Buffer.from(String(value), 'utf8').toString('base64') + '?='; }
async function sendGmailMessage(accessToken, to, subject, body, replyTo) {
  if (!validEmail(to)) throw new Error('A recipient email address is invalid.');
  const boundary = 'preethi_alt_' + crypto.randomBytes(12).toString('hex');
  const plainBody = String(body);
  const htmlEscape = value => value.replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]));
  const htmlBody = '<html><body style="margin:0;padding:16px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.4;color:#222;">' +
    '<div style="max-width:600px;margin:0 auto;">' +
    htmlEscape(plainBody).split(/\n{2,}/).map(paragraph => '<p style="margin:0 0 12px 0;">' + paragraph.replace(/\n/g, '<br>') + '</p>').join('') +
    '</div></body></html>';
  const headers = [
    'To: ' + safeText(to, 254), 'Subject: ' + encodedHeader(safeText(subject, 180)),
    'MIME-Version: 1.0', 'Content-Type: multipart/alternative; boundary="' + boundary + '"'
  ];
  if (replyTo && validEmail(replyTo)) headers.splice(1, 0, 'Reply-To: ' + safeText(replyTo, 254));
  const mime = headers.join('\r\n') + '\r\n\r\n' +
    '--' + boundary + '\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' +
    Buffer.from(plainBody, 'utf8').toString('base64') + '\r\n' +
    '--' + boundary + '\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' +
    Buffer.from(htmlBody, 'utf8').toString('base64') + '\r\n' +
    '--' + boundary + '--';
  let response;
  try {
    response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST', headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: Buffer.from(mime, 'utf8').toString('base64url') })
    });
  } catch (networkError) {
    networkError.deliveryUnknown = true;
    throw networkError;
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.id) {
    console.error('Gmail send failed:', response.status, result.error && result.error.status);
    const sendError = new Error('Gmail could not accept this notification. Please retry or contact the clinic.');
    if (response.status >= 500 || response.status === 408 || (response.ok && !result.id)) sendError.deliveryUnknown = true;
    throw sendError;
  }
  return result.id;
}
function allowedOrigin(origin) {
  if (!origin) return false;
  const allowed = new Set(['https://preethi-ortho-final.vercel.app','https://preethi-ortho-under-dev.vercel.app','https://preethi-ortho-under-dev-vesoratechofficial-3349.vercel.app','https://preethi-ortho-under-dev-git-main-vesoratechofficial-3349.vercel.app']);
  if (process.env.VERCEL_URL) allowed.add('https://' + process.env.VERCEL_URL);
  if (process.env.NODE_ENV !== 'production') { allowed.add('http://localhost:3000'); allowed.add('http://127.0.0.1:3000'); }
  return allowed.has(origin);
}
function json(res, status, value) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.end(JSON.stringify(value));
}
module.exports = {
  SUPABASE_URL, ADMIN_EMAIL, CLINIC_NAME, CLINIC_ADDRESS, REDIRECT_URI, requiredEnv, makeOAuthState, verifyOAuthState,
  storeRefreshToken, getRefreshToken, refreshAccessToken, supabaseRpc, sendGmailMessage,
  safeText, validEmail, allowedOrigin, json
};