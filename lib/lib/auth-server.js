import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from '../config.js';

const ACCESS_COOKIE = '__Host-t07-access';
const REFRESH_COOKIE = '__Host-t07-refresh';
const REFRESH_MAX_AGE = 30 * 24 * 60 * 60;

export function sendJson(res, status, body) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.status(status).json(body);
}
export function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch {} }
  return {};
}
export function sameOrigin(req) {
  const origin = req.headers.origin;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (!origin || !host) return false;
  try { return new URL(origin).host.toLowerCase() === host.toLowerCase(); } catch { return false; }
}
function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try { out[name] = decodeURIComponent(value); } catch { out[name] = value; }
  }
  return out;
}
export function requestCookies(req) { return parseCookies(req.headers.cookie); }
function setCookies(res, access, refresh, expiresIn) {
  const accessAge = Math.max(60, Math.min(86400, Number(expiresIn) || 3600));
  res.setHeader('Set-Cookie', [
    ACCESS_COOKIE + '=' + encodeURIComponent(access) + '; Path=/; Max-Age=' + accessAge + '; HttpOnly; Secure; SameSite=Lax',
    REFRESH_COOKIE + '=' + encodeURIComponent(refresh) + '; Path=/; Max-Age=' + REFRESH_MAX_AGE + '; HttpOnly; Secure; SameSite=Lax'
  ]);
}
export function clearCookies(res) {
  res.setHeader('Set-Cookie', [
    ACCESS_COOKIE + '=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax',
    REFRESH_COOKIE + '=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax'
  ]);
}
function decodeClaims(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(Buffer.from(part, 'base64').toString('utf8'));
  } catch { return null; }
}
async function requestJson(path, method, body, accessToken, extraHeaders) {
  const headers = { apikey: SUPABASE_PUBLISHABLE_KEY, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken) headers.Authorization = 'Bearer ' + accessToken;
  Object.assign(headers, extraHeaders || {});
  const response = await fetch(SUPABASE_URL + path, { method: method || 'GET', headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
  const text = await response.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = { message: 'INVALID_SERVER_RESPONSE' }; } }
  return { response, data };
}
export function authRequest(path, method, body, accessToken) {
  return requestJson(path, method, body, accessToken);
}
export function restRequest(path, method, body, accessToken, prefer) {
  return requestJson('/rest/v1' + path, method, body, accessToken, prefer ? { Prefer: prefer } : {});
}
async function registerSession(user, accessToken) {
  const claims = decodeClaims(accessToken);
  if (!user || !user.id || !claims || !claims.session_id || !claims.exp || Number(claims.exp) * 1000 <= Date.now()) throw new Error('SESSION_CLAIMS_INVALID');
  const params = new URLSearchParams({ on_conflict: 'user_id,session_id' });
  const result = await restRequest('/t07_sessions?' + params.toString(), 'POST', { user_id: user.id, session_id: String(claims.session_id), issued_at: new Date(Number(claims.iat || 0) * 1000 || Date.now()).toISOString() }, accessToken, 'resolution=ignore-duplicates,return=minimal');
  if (!result.response.ok) throw new Error('SESSION_REGISTRATION_FAILED');
}
async function sessionActive(accessToken) {
  const result = await restRequest('/rpc/t07_session_is_active', 'POST', {}, accessToken);
  return result.response.ok && result.data === true;
}
async function refreshSession(refreshToken, res) {
  if (!refreshToken) return null;
  const result = await authRequest('/auth/v1/token?grant_type=refresh_token', 'POST', { refresh_token: refreshToken });
  if (!result.response.ok || !result.data || !result.data.access_token || !result.data.refresh_token || !result.data.user) return null;
  try {
    await registerSession(result.data.user, result.data.access_token);
    if (!(await sessionActive(result.data.access_token))) return null;
  } catch { return null; }
  setCookies(res, result.data.access_token, result.data.refresh_token, result.data.expires_in);
  return { user: result.data.user, accessToken: result.data.access_token, refreshToken: result.data.refresh_token, claims: decodeClaims(result.data.access_token) };
}
export async function loadSession(req, res) {
  const cookies = requestCookies(req);
  let accessToken = cookies[ACCESS_COOKIE];
  const refreshToken = cookies[REFRESH_COOKIE];
  if (accessToken) {
    const verified = await authRequest('/auth/v1/user', 'GET', undefined, accessToken);
    if (verified.response.ok && verified.data && verified.data.id) {
      if (await sessionActive(accessToken)) return { user: verified.data, accessToken, refreshToken, claims: decodeClaims(accessToken) };
      clearCookies(res);
      return null;
    }
  }
  const refreshed = await refreshSession(refreshToken, res);
  if (refreshed) return refreshed;
  if (accessToken || refreshToken) clearCookies(res);
  return null;
}
export async function registerAndSetCookies(res, session) {
  if (!session || !session.access_token || !session.refresh_token || !session.user) throw new Error('SESSION_MISSING');
  await registerSession(session.user, session.access_token);
  if (!(await sessionActive(session.access_token))) throw new Error('SESSION_INACTIVE');
  setCookies(res, session.access_token, session.refresh_token, session.expires_in);
  return { id: session.user.id, email: session.user.email || '' };
}
export async function revokeAllSessions(user, accessToken) {
  const query = new URLSearchParams({ select: 'session_id', user_id: 'eq.' + user.id });
  const listed = await restRequest('/t07_sessions?' + query.toString(), 'GET', undefined, accessToken);
  if (!listed.response.ok || !Array.isArray(listed.data)) throw new Error('SESSION_LIST_FAILED');
  const claims = decodeClaims(accessToken);
  const ids = Array.from(new Set(listed.data.map(row => String(row.session_id)).concat(claims && claims.session_id ? [String(claims.session_id)] : [])));
  if (!ids.length) throw new Error('NO_SESSIONS');
  const payload = ids.map(session_id => ({ user_id: user.id, session_id }));
  const inserted = await restRequest('/t07_revoked_sessions?on_conflict=session_id', 'POST', payload, accessToken, 'resolution=ignore-duplicates,return=minimal');
  if (!inserted.response.ok) throw new Error('SESSION_REVOCATION_FAILED');
  return ids.length;
}
export async function clearRemoteSession(accessToken) {
  if (!accessToken) return;
  try { await authRequest('/auth/v1/logout?scope=global', 'POST', {}, accessToken); } catch {}
}
export function publicUser(user) { return { id: user.id, email: user.email || '' }; }
export function supabaseUrl() { return SUPABASE_URL; }
export function publishableKey() { return SUPABASE_PUBLISHABLE_KEY; }
