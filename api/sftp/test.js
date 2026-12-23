import { requireAdmin } from '../../lib/auth.js';
import { testSftpConnection } from '../../lib/sftp.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
  if (!requireAdmin(req, res)) return;
  const body = req.body || {};
  const fields = ['host', 'username', 'password'];
  if (fields.some(field => typeof body[field] !== 'string' || !body[field].trim())) return res.status(400).json({ error: 'SFTP host, username and password are required.' });
  const result = await testSftpConnection({
    host: body.host,
    port: Number(body.port || 2022),
    username: body.username,
    password: body.password,
    trustedFingerprint: body.hostFingerprint || '',
    timeoutMs: 12000
  });
  return res.status(result.ok || result.needsTrust ? 200 : 400).json(result);
}
