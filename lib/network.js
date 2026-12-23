import dns from 'node:dns/promises';
import net from 'node:net';
import ipaddr from 'ipaddr.js';

function publicAddress(address) {
  try { return ipaddr.parse(address).range() === 'unicast'; }
  catch { return false; }
}

export async function resolvePublicHost(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Local hostnames are not allowed.');
  }
  let records;
  if (net.isIP(host)) records = [{ address: host }];
  else records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records.length || records.some(record => !publicAddress(record.address))) {
    throw new Error('The hostname resolves to a private or reserved network address.');
  }
  return records[0].address;
}

export async function validateWorkerUrl(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Worker URL must use HTTP or HTTPS.');
  if (url.username || url.password) throw new Error('Worker URL cannot contain credentials.');
  if (url.protocol !== 'https:' && process.env.NODE_ENV === 'production') {
    throw new Error('Use HTTPS for public worker connections.');
  }
  const address = await resolvePublicHost(url.hostname);
  return { url, address };
}
