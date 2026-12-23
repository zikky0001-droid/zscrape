export const config = { api: { bodyParser: { sizeLimit: '4mb' } } };

import { requireAdmin } from '../../lib/auth.js';
import { deployWorkerArchive } from '../../lib/sftp.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
  if (!requireAdmin(req, res)) return;
  const body = req.body || {};
  if (typeof body.archiveBase64 !== 'string' || body.archiveBase64.length > 3_500_000) return res.status(400).json({ error: 'A worker ZIP under approximately 2.6 MB is required.' });
  const archive = Buffer.from(body.archiveBase64, 'base64');
  if (archive.length < 4 || archive.length > 2_600_000 || archive.readUInt32LE(0) !== 0x04034b50) return res.status(400).json({ error: 'Invalid or oversized ZIP archive.' });
  try {
    const result = await deployWorkerArchive({
      host: body.host,
      port: Number(body.port || 2022),
      username: body.username,
      password: body.password,
      trustedFingerprint: body.hostFingerprint || '',
      workerRoot: body.workerRoot || '/',
      timeoutMs: 15000
    }, archive);
    return res.status(200).json(result);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
}
