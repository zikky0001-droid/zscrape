import crypto from 'node:crypto';
import net from 'node:net';
import { Client } from 'ssh2';
import { resolvePublicHost } from './network.js';

function fingerprint(key) {
  return `SHA256:${crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/g, '')}`;
}

async function connectSftp({ host, port, username, password, trustedFingerprint, timeoutMs = 12000 }) {
  const address = await resolvePublicHost(host);
  const numericPort = Number(port);
  if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
    throw new Error('SFTP port must be between 1 and 65535.');
  }

  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: address, port: numericPort, timeout: timeoutMs });
    const client = new Client();
    let settled = false;
    let observedFingerprint = '';

    const finish = (error, sftp) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        if (!trustedFingerprint && observedFingerprint) {
          error.fingerprint = observedFingerprint;
          error.code = 'UNTRUSTED_HOST_KEY';
        }
        try { client.end(); } catch {}
        try { socket.destroy(); } catch {}
        reject(error);
      } else {
        resolve({ client, sftp, fingerprint: observedFingerprint });
      }
    };

    const timer = setTimeout(() => finish(new Error('SFTP connection timed out.')), timeoutMs);
    socket.once('error', error => finish(error));
    client.on('error', error => finish(error));
    client.on('ready', () => {
      client.sftp((error, sftp) => {
        if (error) return finish(error);
        finish(null, sftp);
      });
    });
    client.once('end', () => {
      if (!settled) finish(new Error('SFTP connection closed before authentication completed.'));
    });

    client.connect({
      sock: socket,
      username,
      password,
      readyTimeout: timeoutMs,
      hostVerifier: key => {
        observedFingerprint = fingerprint(Buffer.from(key));
        if (!trustedFingerprint) return false;
        return observedFingerprint === trustedFingerprint;
      }
    });
  });
}

export async function testSftpConnection(details) {
  try {
    const { client, sftp, fingerprint: hostFingerprint } = await connectSftp(details);
    const listing = await new Promise((resolve, reject) => sftp.readdir('.', (error, entries) => error ? reject(error) : resolve(entries)));
    client.end();
    return { ok: true, message: `SFTP authenticated. ${listing.length} entries visible.`, fingerprint: hostFingerprint };
  } catch (error) {
    const hostFingerprint = error.fingerprint || '';
    return { ok: false, message: String(error.message || error).slice(0, 240), fingerprint: hostFingerprint, needsTrust: Boolean(hostFingerprint) && error.code === 'UNTRUSTED_HOST_KEY' };
  }
}

export async function deployWorkerArchive(details, archiveBuffer) {
  const unzipper = await import('unzipper');
  const directory = await unzipper.Open.buffer(archiveBuffer);
  if (directory.files.length > 250) throw new Error('Worker archive contains too many files.');
  const entries = [];
  for (const entry of directory.files) {
    if (entry.type !== 'File') continue;
    const relative = entry.path.replace(/\\/g, '/');
    if (relative.startsWith('/') || relative.split('/').includes('..') || relative.includes('\0')) {
      throw new Error('Unsafe file path found in worker archive.');
    }
    const segments = relative.split('/');
    if (segments.some(segment => ['.env', 'node_modules'].includes(segment)) || ['database', 'logs', 'results', 'queue', 'state'].includes(segments[0])) continue;
    const data = await entry.buffer();
    if (data.length > 2_000_000) throw new Error(`Archive file is too large: ${relative}`);
    entries.push({ relative, data });
  }

  const totalBytes = entries.reduce((sum, item) => sum + item.data.length, 0);
  if (totalBytes > 8_000_000) throw new Error('Expanded worker archive exceeds the 8 MB deployment safety limit.');

  const { client, sftp } = await connectSftp(details);
  const root = String(details.workerRoot || '/').replace(/\\/g, '/');
  if (!root.startsWith('/') || root.split('/').includes('..')) throw new Error('Invalid worker directory.');
  const mkdir = remote => new Promise((resolve, reject) => sftp.mkdir(remote, error => {
    if (!error || error.code === 4) resolve();
    else if (/failure|already exists/i.test(error.message || '')) resolve();
    else reject(error);
  }));
  const writeFile = (remote, data) => new Promise((resolve, reject) => sftp.writeFile(remote, data, error => error ? reject(error) : resolve()));

  async function ensureDirectory(remote) {
    const parent = remote.slice(0, remote.lastIndexOf('/'));
    if (!parent || parent === remote) return;
    await ensureDirectory(parent);
    await mkdir(parent);
  }

  try {
    if (root !== '/') await mkdir(root);
    for (const item of entries) {
      const remote = root === '/' ? `/${item.relative}` : `${root}/${item.relative}`;
      await ensureDirectory(remote);
      await writeFile(remote, item.data);
    }
  } finally {
    client.end();
  }
  return { ok: true, filesUploaded: entries.length, remoteDirectory: root, preserved: ['.env', 'database/', 'logs/', 'results/'] };
}


export async function withSftpConnection(details, callback) {
  const connection = await connectSftp(details);
  try { return await callback(connection.sftp, connection.client, connection.fingerprint); }
  finally { try { connection.client.end(); } catch {} }
}

export function sftpWriteFile(sftp, remote, data) {
  return new Promise((resolve,reject)=>sftp.writeFile(remote,data,error=>error?reject(error):resolve()));
}
export function sftpReadFile(sftp, remote) {
  return new Promise((resolve,reject)=>sftp.readFile(remote,(error,data)=>error?reject(error):resolve(Buffer.from(data))));
}
export function sftpExists(sftp, remote) {
  return new Promise(resolve=>sftp.stat(remote,error=>resolve(!error)));
}
export function sftpMkdir(sftp, remote) {
  return new Promise((resolve,reject)=>sftp.mkdir(remote,error=>{ if(!error || /exist|failure/i.test(error.message||'')) resolve(); else reject(error); }));
}
export async function sftpEnsureDir(sftp, remote) {
  const parts=remote.split('/').filter(Boolean); let current=remote.startsWith('/')?'/':'';
  for(const part of parts){ current += (current && !current.endsWith('/')?'/':'')+part; await sftpMkdir(sftp,current); }
}
export function sftpReadDir(sftp, remote) {
  return new Promise((resolve,reject)=>sftp.readdir(remote,(error,entries)=>error?reject(error):resolve(entries)));
}
export function sftpDelete(sftp, remote) {
  return new Promise((resolve,reject)=>sftp.unlink(remote,error=>error?reject(error):resolve()));
}

export function sftpRename(sftp, from, to) {
  return new Promise((resolve,reject)=>sftp.rename(from,to,error=>error?reject(error):resolve()));
}


export function sftpReadChunk(sftp, remote, position, length) {
  return new Promise((resolve, reject) => {
    sftp.open(remote, 'r', (openError, handle) => {
      if (openError) return reject(openError);
      const buffer = Buffer.alloc(Math.max(0, length));
      if (!buffer.length) {
        return sftp.close(handle, closeError => closeError ? reject(closeError) : resolve(Buffer.alloc(0)));
      }
      sftp.read(handle, buffer, 0, buffer.length, position, (readError, bytesRead) => {
        sftp.close(handle, closeError => {
          if (readError) return reject(readError);
          if (closeError) return reject(closeError);
          resolve(buffer.subarray(0, bytesRead));
        });
      });
    });
  });
}
