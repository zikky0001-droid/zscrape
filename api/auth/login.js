import { keyMatches, makeSession, setSessionCookie } from '../../lib/auth.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
  const key = typeof req.body?.key === 'string' ? req.body.key : '';
  try {
    if (!keyMatches(key)) return res.status(401).json({ error: 'Incorrect access key.' });
    setSessionCookie(res, makeSession());
    return res.status(200).json({ ok: true, authenticated: true });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}
