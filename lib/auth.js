import crypto from 'node:crypto';

const COOKIE_NAME = 'dz_session';
const SESSION_MS = 12 * 60 * 60 * 1000;

function secret() {
  const value = process.env.KEY || '';
  if (value.length < 32) throw new Error('Vercel KEY must contain at least 32 characters.');
  return value;
}

function sign(payload) {
  return crypto.createHmac('sha256', secret()).update(payload).digest('base64url');
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

export function keyMatches(input) {
  return safeEqual(input, secret());
}

export function makeSession() {
  const payload = `${Date.now() + SESSION_MS}.${crypto.randomBytes(18).toString('base64url')}`;
  return `${payload}.${sign(payload)}`;
}

export function validSession(token) {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const payload = `${parts[0]}.${parts[1]}`;
  const expires = Number(parts[0]);
  return Number.isSafeInteger(expires) && expires > Date.now() && safeEqual(parts[2], sign(payload));
}

export function getCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return decodeURIComponent(value.join('='));
  }
  return '';
}

export function requireAdmin(req, res) {
  try {
    const token = getCookie(req, COOKIE_NAME);
    if (!validSession(token)) {
      res.status(401).json({ error: 'Session expired. Authenticate again.' });
      return false;
    }
    return true;
  } catch {
    res.status(500).json({ error: 'Server authentication is not configured correctly.' });
    return false;
  }
}

export function setSessionCookie(res, token) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_MS / 1000)}${secure}`);
}

export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`);
}
