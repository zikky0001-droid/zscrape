import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { requireAdmin } from '../../lib/auth.js';
import { validateWorkerUrl } from '../../lib/network.js';

const allowedPaths = new Set([
  '/health', '/v1/status', '/v1/jobs', '/v1/results', '/v1/logs'
]);
const allowedJobPath = /^\/v1\/jobs\/[a-f0-9-]{36}(?:\/(?:cancel|retry))?$/i;
const MAX_RESPONSE_BYTES = 1_500_000;

function requestPinned(url, address, { method, headers, body, timeoutMs = 15000 }) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const family = net.isIP(address);
    let received = 0;
    const chunks = [];
    const requestOptions = {
      method,
      headers,
      lookup: (_hostname, options, callback) => {
        if (options?.all) callback(null, [{ address, family }]);
        else callback(null, address, family);
      }
    };
    if (url.protocol === 'https:' && !family) requestOptions.servername = url.hostname;

    const request = transport.request(url, requestOptions, response => {
      response.on('data', chunk => {
        received += chunk.length;
        if (received > MAX_RESPONSE_BYTES) {
          request.destroy(new Error('Worker response exceeded the 1.5 MB response limit.'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve({
        statusCode: response.statusCode || 502,
        contentType: response.headers['content-type'] || 'application/json',
        body: Buffer.concat(chunks).toString('utf8')
      }));
      response.on('aborted', () => reject(new Error('Worker response was interrupted.')));
      response.on('error', reject);
    });

    request.setTimeout(timeoutMs, () => request.destroy(new Error('Worker request timed out.')));
    request.once('error', reject);
    if (body) request.write(body);
    request.end();
  });
}

export default async function handler(req, res) {
  if (!requireAdmin(req, res)) return;
  if (!['GET', 'POST'].includes(req.method)) return res.status(405).json({ error: 'Method not allowed.' });

  const body = req.body || {};
  const panel = body.panel || {};
  const workerPath = String(body.path || '');
  const method = String(body.workerMethod || req.method).toUpperCase();

  if (!panel.workerUrl || !['GET', 'POST'].includes(method)) {
    return res.status(400).json({ error: 'A worker URL and supported method are required.' });
  }
  if (!allowedPaths.has(workerPath) && !allowedJobPath.test(workerPath)) {
    return res.status(400).json({ error: 'Worker endpoint is not permitted.' });
  }
  if (workerPath === '/v1/jobs' && method !== 'POST' && method !== 'GET') {
    return res.status(400).json({ error: 'Invalid worker method.' });
  }
  if ((workerPath.endsWith('/cancel') || workerPath.endsWith('/retry')) && method !== 'POST') {
    return res.status(400).json({ error: 'Invalid worker method.' });
  }

  try {
    const { url, address } = await validateWorkerUrl(panel.workerUrl);
    url.pathname = workerPath;
    url.search = workerPath === '/v1/jobs' && body.limit
      ? `?limit=${Math.min(200, Math.max(1, Number(body.limit) || 50))}`
      : '';

    const response = await requestPinned(url, address, {
      method,
      timeoutMs: 15000,
      headers: {
        'x-worker-key': process.env.KEY || '',
        ...(method === 'POST' ? { 'content-type': 'application/json' } : {})
      },
      body: method === 'POST' ? JSON.stringify(body.payload || {}) : undefined
    });

    res.setHeader('Cache-Control', 'no-store');
    res.status(response.statusCode);
    res.setHeader('Content-Type', response.contentType);
    return res.send(response.body);
  } catch (error) {
    return res.status(502).json({ error: `Worker connection failed: ${String(error.message || error).slice(0, 180)}` });
  }
}
