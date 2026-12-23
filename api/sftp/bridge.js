import crypto from 'node:crypto';
import path from 'node:path';
import { requireAdmin } from '../../lib/auth.js';
import {
  withSftpConnection, sftpEnsureDir, sftpWriteFile, sftpReadFile,
  sftpReadDir, sftpExists, sftpRename, sftpReadChunk
} from '../../lib/sftp.js';

const json = buffer => JSON.parse(buffer.toString('utf8'));
const safeId = value => /^[a-f0-9-]{16,64}$/i.test(String(value || ''));
const safeFile = value => {
  const name = String(value || '');
  if (!name || name.length > 180 || name.includes('/') || name.includes('\\') || name.includes('..') || name.includes('\0')) {
    throw new Error('Invalid result filename.');
  }
  return name;
};
function sign(payload) {
  const key = process.env.KEY || '';
  if (key.length < 32) throw new Error('Vercel KEY must contain at least 32 characters.');
  return crypto.createHmac('sha256', key).update(JSON.stringify(payload)).digest('hex');
}
function cleanRoot(value) {
  const raw = String(value || '/').trim();
  if (raw === '/' || raw === '') return '/';
  if (raw.includes('\\') || raw.split('/').includes('..')) throw new Error('Invalid worker directory.');
  return path.posix.normalize(raw.startsWith('/') ? raw : `/${raw}`);
}
function joinRoot(root, relative) {
  return root === '/' ? `/${relative}` : `${root}/${relative}`;
}
async function readJson(sftp, file, fallback) {
  if (!(await sftpExists(sftp, file))) return fallback;
  return json(await sftpReadFile(sftp, file));
}
async function resolveWorkerStatus(sftp, preferred) {
  const candidates = [...new Set([preferred, '/', '/devzikky-worker', '/worker', '/app', '/home/container'].filter(Boolean))];
  const checks = [];
  let best = null;
  for (const root of candidates) {
    const statusPath = joinRoot(root, 'state/status.json');
    const heartbeatPath = joinRoot(root, 'state/heartbeat.json');
    const statusExists = await sftpExists(sftp, statusPath);
    const heartbeatExists = await sftpExists(sftp, heartbeatPath);
    checks.push({ root, statusExists, heartbeatExists });
    if (!statusExists && !heartbeatExists) continue;
    let data = null;
    try { data = await readJson(sftp, heartbeatExists ? heartbeatPath : statusPath, null); } catch {}
    const seen = Date.parse(data?.lastSeen || data?.updatedAt || data?.timestamp || '') || 0;
    if (!best || seen > best.seen) {
      best = { seen, root, data, statusPath: statusExists ? statusPath : null, heartbeatPath: heartbeatExists ? heartbeatPath : null };
    }
    if (Date.now() - seen <= 60000) break;
  }
  return best ? { ...best, checks } : { root: preferred, data: null, statusPath: null, heartbeatPath: null, checks };
}

function liveStatus(found) {
  const data = found.data || {};
  const seenValue = data.lastSeen || data.updatedAt || data.timestamp || '';
  const lastSeen = Date.parse(seenValue);
  const ageMs = Number.isFinite(lastSeen) ? Math.max(0, Date.now() - lastSeen) : Infinity;
  const fresh = ageMs <= 60000;
  const online = data.status === 'online' && fresh;
  return {
    ...data,
    workerRoot: found.root,
    status: online ? 'online' : 'offline',
    heartbeatAgeMs: Number.isFinite(ageMs) ? ageMs : null,
    heartbeatFile: found.heartbeatPath,
    statusFile: found.statusPath,
    diagnostics: { heartbeatFound: Boolean(found.heartbeatPath || found.statusPath), checkedRoots: found.checks, freshnessLimitMs: 60000 },
    reason: online ? null : found.data
      ? `A worker status file exists at ${found.root}, but its heartbeat is stale or its status is not online. Last heartbeat age: ${Number.isFinite(ageMs) ? Math.round(ageMs / 1000) + 's' : 'unknown'}.`
      : `No worker heartbeat was found. SFTP roots checked: ${found.checks.map(item => item.root).join(', ')}. Confirm the Worker Directory and that the SFTP file bridge is running.`
  };
}

async function readChunk(sftp, file, offset, length) {
  return sftpReadChunk(sftp, file, offset, length);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
  if (!requireAdmin(req, res)) return;
  const body = req.body || {};
  const panel = body.panel || {};
  const action = String(body.action || '');
  if (!panel.host || !panel.username || !panel.password || !panel.hostFingerprint) {
    return res.status(400).json({ error: 'SFTP details and a verified host fingerprint are required.' });
  }
  try {
    const result = await withSftpConnection({
      host: panel.host,
      port: Number(panel.port || 2022),
      username: panel.username,
      password: panel.password,
      trustedFingerprint: panel.hostFingerprint,
      timeoutMs: 15000
    }, async sftp => {
      let root = cleanRoot(panel.workerRoot);
      const dirs = ['queue/incoming','queue/processing','queue/accepted','queue/controls','state','results','logs'];
      if (action === 'test') {
        const listing = await sftpReadDir(sftp, '.');
        const found = await resolveWorkerStatus(sftp, root);
        return { ok: true, visibleEntries: listing.length, detectedWorkerRoot: found.root, heartbeatFound: Boolean(found.heartbeatPath || found.statusPath), checkedRoots: found.checks };
      }
      if (action === 'status') {
        const found = await resolveWorkerStatus(sftp, root);
        return liveStatus(found);
      }
      const discovered = await resolveWorkerStatus(sftp, root);
      root = discovered.root;
      for (const dir of dirs) await sftpEnsureDir(sftp, joinRoot(root, dir));

      if (action === 'jobs') {
        const data = await readJson(sftp, joinRoot(root, 'state/jobs.json'), { jobs: [] });
        return { jobs: data.jobs || [], updatedAt: data.updatedAt || null, workerRoot: root };
      }
      if (action === 'create') {
        const p = body.payload || {};
        if (!safeId(p.id) || !p.url || !['puppeteer','playwright'].includes(p.engine)) throw new Error('Invalid job request.');
        const envelope = { payload: p, signature: sign(p) };
        const file = joinRoot(root, `queue/incoming/${p.id}.json`);
        const temp = `${file}.uploading`;
        if (await sftpExists(sftp, file)) throw new Error('A job with this ID already exists.');
        await sftpWriteFile(sftp, temp, Buffer.from(JSON.stringify(envelope)));
        await sftpRename(sftp, temp, file);
        return { job: { ...p, status: 'queued', createdAt: new Date().toISOString() }, workerRoot: root, message: 'Job delivered to the selected panel queue.' };
      }
      if (action === 'cancel') {
        if (!safeId(body.id)) throw new Error('Invalid job ID.');
        const control = joinRoot(root, `queue/controls/${body.id}.cancel`);
        const temp = `${control}.uploading`;
        await sftpWriteFile(sftp, temp, Buffer.from('cancel'));
        await sftpRename(sftp, temp, control);
        return { job: { id: body.id, status: 'cancellation_requested' } };
      }
      if (action === 'retry') {
        if (!safeId(body.id)) throw new Error('Invalid job ID.');
        const old = await readJson(sftp, joinRoot(root, `results/${body.id}.json`), null);
        if (!old?.job || !['failed','interrupted','cancelled'].includes(old.job.status)) throw new Error('Only failed, interrupted or cancelled jobs can be retried.');
        const payload = { id: crypto.randomUUID(), url: old.job.url, engine: old.job.engine, options: old.job.options || {}, retryOf: body.id, createdAt: new Date().toISOString() };
        const envelope = { payload, signature: sign(payload) };
        const file = joinRoot(root, `queue/incoming/${payload.id}.json`);
        const temp = `${file}.uploading`;
        await sftpWriteFile(sftp, temp, Buffer.from(JSON.stringify(envelope)));
        await sftpRename(sftp, temp, file);
        return { job: { ...payload, status: 'queued' }, message: 'Retry delivered to the selected panel.' };
      }
      if (action === 'job') {
        if (!safeId(body.id)) throw new Error('Invalid job ID.');
        return await readJson(sftp, joinRoot(root, `results/${body.id}.json`), { job: null, events: [], pending: true });
      }
      if (action === 'files') {
        if (!safeId(body.id)) throw new Error('Invalid job ID.');
        const manifest = await readJson(sftp, joinRoot(root, `results/${body.id}/manifest.json`), null);
        if (!manifest) throw new Error('Result files are not ready yet.');
        return { manifest };
      }
      if (action === 'file-chunk') {
        if (!safeId(body.id)) throw new Error('Invalid job ID.');
        const filename = safeFile(body.filename);
        const offset = Math.max(0, Number(body.offset) || 0);
        const length = Math.min(256 * 1024, Math.max(1, Number(body.length) || 256 * 1024));
        const manifest = await readJson(sftp, joinRoot(root, `results/${body.id}/manifest.json`), null);
        const item = manifest?.files?.find(file => file.name === filename);
        if (!item) throw new Error('File is not listed in this job manifest.');
        if (offset > item.bytes) throw new Error('Download offset is outside the file.');
        const buffer = await readChunk(sftp, joinRoot(root, `results/${body.id}/${filename}`), offset, Math.min(length, item.bytes - offset));
        return { filename, offset, totalBytes: item.bytes, bytes: buffer.length, base64: buffer.toString('base64'), done: offset + buffer.length >= item.bytes };
      }
      if (action === 'logs') {
        const file = joinRoot(root, 'logs/worker.log');
        if (!(await sftpExists(sftp, file))) return { lines: [] };
        const content = (await sftpReadFile(sftp, file)).toString('utf8');
        return { lines: content.split('\n').filter(Boolean).slice(-200) };
      }
      throw new Error('Unsupported SFTP bridge action.');
    });
    return res.status(200).json(result);
  } catch (error) {
    return res.status(400).json({ error: String(error.message || error).slice(0, 500) });
  }
}
