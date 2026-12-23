/* ================================================================
   DEVZIKKY UNIVERSAL SCRAPER — FRONTEND CONTROLLER
   Local encrypted panel registry + Vercel API + panel worker proxy.
   ================================================================ */

const STORAGE_KEY = 'devzikky.encrypted-panel-registry.v1';
const APP_VERSION = '1.0.0';
const state = {
  accessKey: '',
  panels: [],
  jobs: [],
  results: [],
  logs: [],
  activePage: 'overview',
  lastUpdated: null,
  selectedJob: null,
  fingerprintCandidate: null,
  refreshTimer: null,
  refreshBusy: false,
  matrixEnabled: true,
  reducedMotion: false
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const safeText = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const formatDate = value => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
};
const formatBytes = value => {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
};
const statusLabel = value => ({ online: 'Online', offline: 'Offline', unreachable: 'Unreachable', unknown: 'Unknown', untested: 'Not tested' })[value] || value || 'Unknown';
const randomId = () => crypto.randomUUID();

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: { ...(options.body instanceof FormData ? {} : { 'content-type': 'application/json' }), ...(options.headers || {}) }
  });
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json().catch(() => ({})) : await response.text();
  if (response.status === 401 && state.accessKey && path !== '/api/auth/login') {
    logout();
    toast('Session expired. Log in again.', 'error');
  }
  if (!response.ok) throw new Error(data?.error || `Request failed with HTTP ${response.status}.`);
  return data;
}

function toast(message, type = 'success') {
  const region = $('#toast-region');
  const element = document.createElement('div');
  element.className = `toast ${type}`;
  element.textContent = message;
  region.append(element);
  setTimeout(() => element.remove(), 4600);
}

function notice(message, type = 'info') {
  const element = $('#global-notice');
  element.textContent = message;
  element.className = `global-notice is-visible${type === 'error' ? ' is-error' : type === 'success' ? ' is-success' : ''}`;
  window.clearTimeout(notice.timer);
  notice.timer = window.setTimeout(() => element.classList.remove('is-visible'), 6500);
}

/* Encrypted browser-local panel registry. The access key is only held in memory. */
async function deriveVaultKey(passphrase, salt) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310000, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary);
}

function fromBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function encryptRegistry() {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveVaultKey(state.accessKey, salt);
  const clear = new TextEncoder().encode(JSON.stringify({ version: 1, panels: state.panels }));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, clear);
  const packageData = { version: 1, salt: toBase64(salt), iv: toBase64(iv), ciphertext: toBase64(encrypted) };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(packageData));
}

async function decryptRegistry(passphrase, packageData) {
  const salt = fromBase64(packageData.salt);
  const iv = fromBase64(packageData.iv);
  const key = await deriveVaultKey(passphrase, salt);
  const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, fromBase64(packageData.ciphertext));
  const data = JSON.parse(new TextDecoder().decode(clear));
  if (!Array.isArray(data.panels)) throw new Error('Encrypted panel registry has an invalid format.');
  return data.panels;
}

async function saveRegistry() {
  if (!state.accessKey) throw new Error('The local registry is locked. Authenticate again.');
  await encryptRegistry();
}

async function restoreRegistry() {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (!stored) { state.panels = []; return; }
  try {
    state.panels = await decryptRegistry(state.accessKey, JSON.parse(stored));
  } catch {
    state.panels = [];
    toast('The local panel registry could not be unlocked. Check that the correct KEY was entered or restore an export.', 'error');
  }
}

/* Theme and reduced-motion preferences. */
function setTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('devzikky.theme', next);
  $$('[data-set-theme]').forEach(button => button.classList.toggle('is-selected', button.dataset.setTheme === next));
}

function configureTheme() {
  const saved = localStorage.getItem('devzikky.theme') || 'dark';
  setTheme(saved);
  state.matrixEnabled = localStorage.getItem('devzikky.matrix') !== 'false';
  state.reducedMotion = localStorage.getItem('devzikky.motion') === 'true';
  $('#matrix-toggle').checked = state.matrixEnabled;
  $('#motion-toggle').checked = state.reducedMotion;
  document.documentElement.classList.toggle('reduce-motion', state.reducedMotion);
  $('#matrix-canvas').style.display = state.matrixEnabled ? '' : 'none';
}

/* Navigation and modal utilities. */
function goToPage(page) {
  if (!$(`#view-${page}`)) return;
  state.activePage = page;
  $$('.page-view').forEach(view => view.classList.toggle('is-current', view.dataset.page === page));
  $$('.nav-item[data-view]').forEach(button => button.classList.toggle('is-active', button.dataset.view === page));
  const label = $(`.nav-item[data-view="${page}"] span:nth-child(2)`)?.textContent || page;
  $('#breadcrumb-current').textContent = label;
  $('#sidebar').classList.remove('mobile-open');
  if (page === 'panels') renderPanels();
  if (page === 'studio') renderPanelSelects();
  if (page === 'jobs') renderJobs();
  if (page === 'results') renderResults();
  if (page === 'deployments') renderPanelSelects();
  if (page === 'logs') renderPanelSelects();
}

function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.classList.add('is-open');
  modal.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
}

function closeModal(modal) {
  const element = typeof modal === 'string' ? document.getElementById(modal) : modal;
  if (!element) return;
  element.classList.remove('is-open');
  element.setAttribute('aria-hidden', 'true');
  if (!$('.modal-backdrop.is-open')) document.body.style.overflow = '';
}

/* Login and session state. */
async function login(event) {
  event?.preventDefault();
  const key = $('#access-key').value;
  $('#login-error').textContent = '';
  if (key.length < 32) {
    $('#login-error').textContent = 'Use a long shared key with at least 32 characters.';
    return;
  }
  const submit = $('#login-form button[type="submit"]');
  submit.disabled = true;
  submit.querySelector('span').textContent = 'Verifying access...';
  try {
    await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ key }) });
    state.accessKey = key;
    await restoreRegistry();
    $('#login-screen').classList.add('is-hidden');
    $('#app-shell').classList.remove('is-hidden');
    configureTheme();
    renderAll();
    await refreshAll();
    startPolling();
    toast('DEVZIKKY workspace unlocked.');
  } catch (error) {
    $('#login-error').textContent = error.message;
  } finally {
    submit.disabled = false;
    submit.querySelector('span').textContent = 'Authenticate securely';
  }
}

async function logout() {
  stopPolling();
  try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); } catch {}
  state.accessKey = '';
  state.jobs = [];
  state.panels = [];
  $('#app-shell').classList.add('is-hidden');
  $('#login-screen').classList.remove('is-hidden');
  $('#access-key').value = '';
  $('#login-error').textContent = '';
}

/* Panel registry and connection checks. */
function getPanel(id) { return state.panels.find(panel => panel.id === id); }

async function addPanel(event) {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const panel = {
    id: randomId(),
    name: String(form.get('name') || '').trim(),
        host: String(form.get('host') || '').trim(),
    port: Number(form.get('port') || 2022),
    username: String(form.get('username') || '').trim(),
    password: String(form.get('password') || ''),
    hostFingerprint: '',
    workerRoot: String(form.get('workerRoot') || '/').trim() || '/',
    sftpStatus: 'untested',
    workerStatus: 'unknown',
    lastChecked: null,
    resourceSnapshot: null
  };
  try {
    if (panel.port < 1 || panel.port > 65535) throw new Error('SFTP port is invalid.');
    if (!panel.name || !panel.host || !panel.username || !panel.password) throw new Error('Complete all required SFTP fields.');
    state.panels.push(panel);
    await saveRegistry();
    closeModal('add-panel-modal');
    formElement.reset();
    $('#panel-port').value = '2022';
    renderAll();
    notice(`Panel ${panel.name} saved in this browser's encrypted local registry. Test SFTP and worker files next.`, 'success');
    await testPanelSftp(panel.id);
  } catch (error) {
    $('#panel-form-message').textContent = error.message;
  }
}

async function sftpTest(panel) {
  const result = await api('/api/sftp/test', {
    method: 'POST',
    body: JSON.stringify({ host: panel.host, port: panel.port, username: panel.username, password: panel.password, hostFingerprint: panel.hostFingerprint })
  });
  return result;
}

async function testPanelSftp(id) {
  const panel = getPanel(id);
  if (!panel) return;
  try {
    const result = await sftpTest(panel);
    if (result.ok) {
      panel.sftpStatus = 'online';
      await saveRegistry();
      toast(`${panel.name}: SFTP connection successful.`);
      await checkPanel(id);
    } else if (result.needsTrust && result.fingerprint) {
      state.fingerprintCandidate = { panelId: id, fingerprint: result.fingerprint };
      $('#observed-fingerprint').textContent = result.fingerprint;
      openModal('fingerprint-modal');
    } else {
      panel.sftpStatus = 'offline';
      await saveRegistry();
      toast(`${panel.name}: ${result.message}`, 'error');
    }
  } catch (error) {
    panel.sftpStatus = 'unreachable';
    await saveRegistry();
    toast(`${panel.name}: ${error.message}`, 'error');
  }
  renderAll();
}

async function trustFingerprint() {
  const candidate = state.fingerprintCandidate;
  if (!candidate) return;
  const panel = getPanel(candidate.panelId);
  if (!panel) return;
  panel.hostFingerprint = candidate.fingerprint;
  try {
    await saveRegistry();
    closeModal('fingerprint-modal');
    const result = await sftpTest(panel);
    if (!result.ok) throw new Error(result.message || 'SFTP authentication failed after pinning the host key.');
    panel.sftpStatus = 'online';
    await saveRegistry();
    toast(`${panel.name}: host fingerprint pinned and SFTP verified.`);
    await checkPanel(panel.id);
  } catch (error) {
    panel.sftpStatus = 'offline';
    await saveRegistry();
    toast(error.message, 'error');
  } finally {
    state.fingerprintCandidate = null;
    renderAll();
  }
}

async function workerRequest(panel, workerPath, method = 'GET', payload = {}, limit = 100) {
  let action='status', body={};
  if (workerPath === '/v1/status') action='status';
  else if (workerPath === '/v1/jobs' && method === 'GET') action='jobs';
  else if (workerPath === '/v1/jobs' && method === 'POST') { action='create'; body.payload={id:randomId(),...payload}; }
  else if (workerPath.startsWith('/v1/jobs/') && workerPath.endsWith('/cancel')) { action='cancel'; body.id=workerPath.split('/')[3]; }
  else if (workerPath.startsWith('/v1/jobs/') && workerPath.endsWith('/retry')) { action='retry'; body.id=workerPath.split('/')[3]; }
  else if (workerPath.startsWith('/v1/jobs/')) { action='job'; body.id=workerPath.split('/')[3]; }
  else if (workerPath === '/v1/logs') action='logs';
  else if (workerPath === '/v1/files') { action='files'; body.id=payload.id; }
  else if (workerPath === '/v1/file-chunk') { action='file-chunk'; body={...payload}; }
  else throw new Error('Unsupported panel operation.');
  return api('/api/sftp/bridge',{method:'POST',body:JSON.stringify({action,panel:{host:panel.host,port:panel.port,username:panel.username,password:panel.password,hostFingerprint:panel.hostFingerprint,workerRoot:panel.workerRoot || '/'},...body})});
}

async function checkPanel(id) {
  const panel = getPanel(id);
  if (!panel) return;
  if (!panel.hostFingerprint) return testPanelSftp(id);
  panel.workerStatus = 'checking';
  renderAll();
  try {
    const status = await workerRequest(panel, '/v1/status', 'GET');
    panel.workerStatus = status.status === 'online' ? 'online' : 'offline';
    if (status.workerRoot) panel.workerRoot = status.workerRoot;
    panel.resourceSnapshot = status;
    panel.lastChecked = new Date().toISOString();
    panel.workerVersion = status.version;
    panel.workerError = status.reason || '';
    panel.engineAvailability = status.engines;
    panel.queueSnapshot = status.concurrency;
  } catch (error) {
    panel.workerStatus = /401|Unauthorized|Invalid worker access key/i.test(error.message) ? 'auth-error' : (panel.sftpStatus === 'online' ? 'unreachable' : 'offline');
    panel.workerError = error.message;
    panel.lastChecked = new Date().toISOString();
  }
  await saveRegistry();
  renderAll();
  return panel;
}

async function checkAllPanels() {
  await Promise.allSettled(state.panels.map(panel => checkPanel(panel.id)));
}

async function removePanel(id) {
  const panel = getPanel(id);
  if (!panel || !window.confirm(`Remove ${panel.name} from this browser's panel registry? Its Pterodactyl files and local database will NOT be deleted.`)) return;
  state.panels = state.panels.filter(item => item.id !== id);
  state.jobs = state.jobs.filter(job => job.panelId !== id);
  await saveRegistry();
  renderAll();
  toast(`${panel.name} removed from this browser only.`);
}

/* Worker job operations. */
async function loadPanelJobs(panel) {
  const response = await workerRequest(panel, '/v1/jobs', 'GET', {}, 150);
  return (response.jobs || []).map(job => ({ ...job, panelId: panel.id, panelName: panel.name }));
}

async function refreshAll() {
  if (state.refreshBusy || !state.accessKey) return;
  state.refreshBusy = true;
  try {
    const panelResults = await Promise.allSettled(state.panels.map(async panel => {
      if (!panel.hostFingerprint) throw new Error('Tap Test SFTP and trust the host fingerprint.');
      const status = await workerRequest(panel, '/v1/status', 'GET');
      panel.workerStatus = status.status === 'online' ? 'online' : 'offline';
      if (status.workerRoot) panel.workerRoot = status.workerRoot;
      panel.resourceSnapshot = status;
      panel.workerError = status.reason || '';
      panel.queueSnapshot = status.concurrency;
      panel.engineAvailability = status.engines;
      panel.workerVersion = status.version;
      panel.lastChecked = new Date().toISOString();
      const jobs = await loadPanelJobs(panel);
      return jobs;
    }));
    const merged = [];
    panelResults.forEach((result, index) => {
      if (result.status === 'fulfilled') merged.push(...result.value);
      else {
        const panel = state.panels[index];
        panel.workerStatus = panel.sftpStatus === 'online' ? 'unreachable' : 'offline';
        panel.workerError = result.reason?.message || 'Worker status could not be read through SFTP.';
        panel.lastChecked = new Date().toISOString();
      }
    });
    state.jobs = merged.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    state.lastUpdated = new Date();
    await saveRegistry();
    renderAll();
  } catch (error) {
    notice(error.message, 'error');
  } finally {
    state.refreshBusy = false;
  }
}

function selectedEngine() { return $('input[name="engine"]:checked')?.value || 'puppeteer'; }
function selectedPanel() { return getPanel($('#job-panel').value); }

function parseRequestHeaders() {
  const raw = $('#request-headers')?.value.trim() || '';
  if (!raw) return {};
  let headers;
  try { headers = JSON.parse(raw); } catch { throw new Error('Request headers must be valid JSON.'); }
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) throw new Error('Request headers must be a JSON object.');
  const safe = {};
  for (const [name, value] of Object.entries(headers).slice(0, 30)) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,80}$/.test(name)) throw new Error(`Invalid header name: ${name}`);
    if (/^(host|cookie|origin|referer|content-length|connection|upgrade|proxy-)/i.test(name)) throw new Error(`Header is controlled by the browser and cannot be set: ${name}`);
    safe[name] = String(value).slice(0, 2000);
  }
  return safe;
}

async function submitJob(urlOverride = '') {
  const panel = selectedPanel();
  if (!panel) throw new Error('Add and select an online panel first.');
  if (panel.workerStatus !== 'online') throw new Error('The selected panel worker is not reporting online through SFTP. Check the server, worker process and KEY.');
  const url = urlOverride || $('#job-url').value.trim();
  const payload = {
    url,
    engine: selectedEngine(),
    options: {
      method: $('#request-method').value,
      headers: parseRequestHeaders(),
      body: $('#request-body').value.slice(0, 100000),
      extractionScript: $('#extraction-script').value.slice(0, 12000),
      includeText: $('#extract-text').checked,
      includeLinks: $('#extract-links').checked,
      includeHtml: $('#extract-html').checked,
      screenshot: $('#extract-screenshot').checked,
      maxLinks: Math.max(0, Math.min(150, Number($('#max-links').value) || 0)),
      selector: $('#custom-selector').value.trim().slice(0, 300),
      waitForSelector: $('#wait-selector').value.trim().slice(0, 300),
      waitForMs: Math.max(0, Math.min(10000, Number($('#wait-delay').value) || 0))
    }
  };
  const response = await workerRequest(panel, '/v1/jobs', 'POST', payload);
  toast(`Job ${response.job.id.slice(0, 8)} queued on ${panel.name}.`);
  await refreshAll();
  goToPage('jobs');
}

async function runSmokeTest() {
  try {
    if (!$('#job-panel').value) {
      renderPanelSelects();
      throw new Error('Select a panel in Scraper Studio before running the browser test.');
    }
    await submitJob('https://example.com');
  } catch (error) { toast(error.message, 'error'); }
}

async function cancelJob(panelId, id) {
  const panel = getPanel(panelId);
  if (!panel) return;
  try {
    const result = await workerRequest(panel, `/v1/jobs/${id}/cancel`, 'POST', {});
    toast(`Job ${id.slice(0, 8)}: ${result.job.status}.`);
    await refreshAll();
  } catch (error) { toast(error.message, 'error'); }
}

async function inspectJob(panelId, id) {
  const panel = getPanel(panelId);
  if (!panel) return;
  try {
    const response = await workerRequest(panel, `/v1/jobs/${id}`, 'GET');
    if (!response.job) throw new Error('The worker has not published this job detail yet. Refresh in a few seconds.');
    state.selectedJob = { ...response, panelName: panel.name, panelId };
    renderJobDetail();
    openModal('job-detail-modal');
  } catch (error) { toast(error.message, 'error'); }
}

function renderJobDetail() {
  const selected = state.selectedJob;
  if (!selected) return;
  const job = selected.job;
  $('#job-detail-title').textContent = `Job ${job.id.slice(0, 8)}`;
  $('#job-detail-subtitle').textContent = `${selected.panelName} · ${job.engine} · ${job.status}`;
  const result = job.result || {};
  const events = (selected.events || []).map(item => `${item.created_at} · ${item.event_type} · ${item.message}`).join('\n');
  $('#job-detail-content').innerHTML = `
    <div class="detail-block"><h3>Request</h3><p><strong>Target:</strong> ${safeText(job.url)}</p><p><strong>Status:</strong> ${safeText(job.status)} · <strong>Attempts:</strong> ${safeText(job.attempts)}</p><p><strong>Created:</strong> ${safeText(formatDate(job.createdAt))}</p></div>
    <div class="detail-block"><h3>Extraction summary</h3><p><strong>Title:</strong> ${safeText(result.title || '—')}</p><p><strong>Final URL:</strong> ${safeText(result.finalUrl || '—')}</p><p><strong>Engine used:</strong> ${safeText(result.actualEngine || '—')} ${result.usedFallback ? '(fallback)' : ''}</p><p><strong>HTTP status:</strong> ${safeText(result.httpStatus ?? '—')}</p><p><strong>Outcome:</strong> ${safeText(result.outcome || '—')} · <strong>Classification:</strong> ${safeText(result.classification || '—')}</p><p><strong>Duration:</strong> ${safeText(result.durationMs != null ? `${(result.durationMs / 1000).toFixed(2)}s` : '—')}</p><p><strong>Links:</strong> ${safeText(result.links?.length ?? 0)}</p></div>
    ${result.browserAttempts?.length ? `<div class="detail-block"><h3>Browser attempts</h3><pre>${safeText(JSON.stringify(result.browserAttempts, null, 2).slice(0, 12000))}</pre></div>` : ''}
    ${result.diagnosticHeaders && Object.keys(result.diagnosticHeaders).length ? `<div class="detail-block"><h3>Response diagnostics</h3><pre>${safeText(JSON.stringify(result.diagnosticHeaders, null, 2))}</pre></div>` : ''}
    ${job.error ? `<div class="detail-block"><h3>Error</h3><pre>${safeText(job.error)}</pre></div>` : ''}
    ${result.text ? `<div class="detail-block"><h3>Visible text</h3><pre>${safeText(result.text.slice(0, 25000))}</pre></div>` : ''}
    ${result.selectedElements?.length ? `<div class="detail-block"><h3>Custom selector matches</h3><pre>${safeText(JSON.stringify(result.selectedElements, null, 2).slice(0, 25000))}</pre></div>` : ''}
    ${result.html ? `<div class="detail-block"><h3>Rendered HTML (preview)</h3><pre>${safeText(result.html.slice(0, 12000))}</pre></div>` : ''}
    ${result.customData !== undefined ? `<div class="detail-block"><h3>Custom extraction output</h3><pre>${safeText(JSON.stringify(result.customData, null, 2).slice(0, 20000))}</pre></div>` : ''}
    ${result.artifactManifest ? `<div class="detail-block"><h3>Saved files</h3><p>${safeText(result.artifactManifest.files?.length || 0)} files · ZIP bundle available</p><pre>${safeText((result.artifactManifest.files || []).map(file => `${file.name} · ${formatBytes(file.bytes)}`).join('\n'))}</pre></div>` : ''}
    ${events ? `<div class="detail-block"><h3>Job events</h3><pre>${safeText(events)}</pre></div>` : ''}
  `;
}

async function downloadJobArtifact(filename) {
  const selected = state.selectedJob;
  if (!selected) return;
  const panel = getPanel(selected.panelId);
  if (!panel) throw new Error('The source panel is not available in this browser registry.');
  const listing = await workerRequest(panel, '/v1/files', 'GET', { id: selected.job.id });
  const file = listing.manifest?.files?.find(item => item.name === filename);
  if (!file) throw new Error(`The ${filename} file is not available for this job.`);
  const parts = [];
  let offset = 0;
  while (offset < file.bytes) {
    const chunk = await workerRequest(panel, '/v1/file-chunk', 'POST', {
      id: selected.job.id,
      filename,
      offset,
      length: 256 * 1024
    });
    const binary = atob(chunk.base64 || '');
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    parts.push(bytes);
    offset += chunk.bytes;
    if (!chunk.bytes && offset < file.bytes) throw new Error('The file transfer stopped before completion.');
    notice(`Downloading ${filename}: ${Math.min(100, Math.round(offset / file.bytes * 100))}%`);
  }
  const mime = file.contentType || 'application/octet-stream';
  const blob = new Blob(parts, { type: mime });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename === 'bundle.zip' ? `devzikky-${selected.job.id}.zip`
    : `devzikky-${selected.job.id}-${filename}`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
  toast(`${filename} downloaded.`);
}

function downloadSelectedResult() {
  downloadJobArtifact('results.json').catch(error => toast(error.message, 'error'));
}

function downloadSelectedZip() {
  downloadJobArtifact('bundle.zip').catch(error => toast(error.message, 'error'));
}

/* Deployment through SFTP. ZIP bytes are uploaded to the serverless endpoint,
   unpacked there, and transferred as individual safe relative paths. */
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

async function deployWorker() {
  const panel = getPanel($('#deploy-panel').value);
  const file = $('#worker-zip').files?.[0];
  if (!panel) return toast('Select a destination panel.', 'error');
  if (!file) return toast('Choose the DEVZIKKY worker ZIP first.', 'error');
  if (!file.name.toLowerCase().endsWith('.zip')) return toast('Only ZIP archives are supported.', 'error');
  if (file.size > 2_600_000) return toast('The worker ZIP must be smaller than 2.6 MB for this Vercel upload endpoint.', 'error');
  if (!panel.hostFingerprint) return toast('Test SFTP and pin its verified host fingerprint before deployment.', 'error');

  const button = $('#deploy-worker');
  button.disabled = true;
  button.textContent = 'Uploading worker files...';
  $('#deployment-progress').classList.add('is-active');
  $('#deployment-message').textContent = 'Connecting to SFTP and transferring the archive contents. Existing panel state is preserved.';
  try {
    const archiveBase64 = arrayBufferToBase64(await file.arrayBuffer());
    const result = await api('/api/sftp/deploy', {
      method: 'POST',
      body: JSON.stringify({
        host: panel.host, port: panel.port, username: panel.username,
        password: panel.password, hostFingerprint: panel.hostFingerprint,
        workerRoot: panel.workerRoot || '/', archiveBase64
      })
    });
    $('#deployment-message').textContent = `${result.filesUploaded} files uploaded to ${result.remoteDirectory}. Preserved: ${result.preserved.join(', ')}.`;
    toast(`${panel.name}: worker files uploaded. Run npm install and browser installation in the Pterodactyl console.`);
  } catch (error) {
    $('#deployment-message').textContent = error.message;
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
    button.innerHTML = 'Upload worker files via SFTP <b>↗</b>';
    window.setTimeout(() => $('#deployment-progress').classList.remove('is-active'), 800);
  }
}

/* Rendering helpers. No server response is inserted as raw HTML without escaping. */
function renderPanelSelects() {
  const options = state.panels.map(panel => `<option value="${safeText(panel.id)}">${safeText(panel.name)} · ${safeText(statusLabel(panel.workerStatus))}</option>`).join('');
  const panelSelect = $('#job-panel');
  const deploymentSelect = $('#deploy-panel');
  const jobFilter = $('#job-panel-filter');
  const logSelect = $('#logs-panel');
  const oldJob = panelSelect.value;
  const oldDeployment = deploymentSelect.value;
  const oldFilter = jobFilter.value;
  const oldLogs = logSelect.value;
  panelSelect.innerHTML = `<option value="">Select a panel</option>${options}`;
  deploymentSelect.innerHTML = `<option value="">Select a panel</option>${state.panels.map(panel => `<option value="${safeText(panel.id)}">${safeText(panel.name)}</option>`).join('')}`;
  jobFilter.innerHTML = `<option value="all">All panels</option>${state.panels.map(panel => `<option value="${safeText(panel.id)}">${safeText(panel.name)}</option>`).join('')}`;
  logSelect.innerHTML = `<option value="">Select panel</option>${state.panels.map(panel => `<option value="${safeText(panel.id)}">${safeText(panel.name)}</option>`).join('')}`;
  if (getPanel(oldJob)) panelSelect.value = oldJob;
  if (getPanel(oldDeployment)) deploymentSelect.value = oldDeployment;
  if (oldFilter === 'all' || getPanel(oldFilter)) jobFilter.value = oldFilter || 'all';
  if (getPanel(oldLogs)) logSelect.value = oldLogs;
  updateSelectedPanelStatus();
}

function updateSelectedPanelStatus() {
  const panel = selectedPanel();
  const container = $('#selected-panel-status');
  if (!panel) {
    container.innerHTML = '<span class="status-dot status-dot-muted"></span><span>Add and test a panel to see its live worker status.</span>';
    return;
  }
  container.innerHTML = `<span class="status-dot ${panel.workerStatus === 'online' ? '' : 'status-dot-muted'}"></span><span>${safeText(panel.name)} · ${safeText(statusLabel(panel.workerStatus))} · SFTP ${safeText(statusLabel(panel.sftpStatus))}</span>`;
}

function renderPanelMini(panel) {
  const resource = panel.resourceSnapshot || {};
  const memory = resource.memory || {};
  const disk = resource.disk || {};
  const diskPercent = disk.totalBytes ? Math.min(100, disk.usedBytes / disk.totalBytes * 100) : 0;
  const memoryLabel = memory.rssBytes ? `${formatBytes(memory.rssBytes)} worker RSS` : 'Not reported';
  const diskLabel = disk.totalBytes ? `${formatBytes(disk.usedBytes)} / ${formatBytes(disk.totalBytes)}` : 'Not reported';
  const queue = resource.concurrency || panel.queueSnapshot || {};
  const online = panel.workerStatus === 'online';
  return `<article class="panel-mini-card">
    <div class="panel-mini-head"><strong>${safeText(panel.name)}</strong><span class="status-badge ${online ? 'online' : panel.workerStatus === 'offline' ? 'offline' : 'unknown'}">${safeText(statusLabel(panel.workerStatus))}</span></div>
    <p class="panel-mini-host">${safeText(panel.host)}:${safeText(panel.port)} · SFTP file bridge</p>
    <div class="mini-resource"><div class="mini-resource-head"><span>WORKER MEMORY (PROCESS RSS)</span><b>${safeText(memoryLabel)}</b></div></div>
    <div class="mini-resource"><div class="mini-resource-head"><span>VISIBLE FILESYSTEM MOUNT</span><b>${safeText(diskLabel)}</b></div><div class="resource-track"><i style="width:${diskPercent}%"></i></div></div>
    <div class="mini-resource-head"><span>JOB SLOTS</span><b>${safeText(queue.active ?? '—')} / ${safeText(queue.maximum ?? 2)} · ${safeText(queue.queue?.queued ?? '—')} queued</b></div>
    <div class="panel-mini-head"><small class="muted">SFTP: ${safeText(statusLabel(panel.sftpStatus))} · Checked ${safeText(formatDate(panel.lastChecked))}</small></div>
    <div class="panel-mini-head"><small class="muted">Browser binaries: Puppeteer ${resource.engines ? (resource.engines.puppeteer ? 'ready' : 'missing') : 'not reported'} · Playwright ${resource.engines ? (resource.engines.playwright ? 'ready' : 'missing') : 'not reported'} · Filesystem totals may not equal the Pterodactyl disk allocation.</small></div>
    ${panel.workerError || resource.reason ? `<div class="notice-banner notice-warning compact-notice"><span>!</span><div><strong>Connection diagnostics</strong><p>${safeText(panel.workerError || resource.reason)}</p></div></div>` : ''}
    <div class="panel-card-actions">
      <button class="button button-quiet" data-panel-action="sftp" data-panel-id="${safeText(panel.id)}">Test SFTP</button>
      <button class="button button-secondary" data-panel-action="worker" data-panel-id="${safeText(panel.id)}">Ping worker</button>
      <button class="button button-quiet" data-panel-action="deploy" data-panel-id="${safeText(panel.id)}">Deploy</button>
      <button class="button button-danger-quiet" data-panel-action="remove" data-panel-id="${safeText(panel.id)}">Remove</button>
    </div>
  </article>`;
}

function renderPanels() {
  const query = ($('#panel-search')?.value || '').toLowerCase();
  const filter = $('#panel-status-filter')?.value || 'all';
  const visible = state.panels.filter(panel => {
    const matchesQuery = `${panel.name} ${panel.host}`.toLowerCase().includes(query);
    const matchesStatus = filter === 'all' || (filter === 'online' ? panel.workerStatus === 'online' : filter === 'offline' ? panel.workerStatus !== 'online' && panel.workerStatus !== 'untested' : panel.workerStatus === 'untested');
    return matchesQuery && matchesStatus;
  });
  $('#panel-count-label').textContent = `${visible.length} of ${state.panels.length} panels`;
  $('#panels-grid').innerHTML = visible.length
    ? visible.map(renderPanelMini).join('')
    : `<div class="large-empty-state"><div class="empty-illustration">▤</div><h3>${state.panels.length ? 'No matching panels' : 'No panels connected yet'}</h3><p>${state.panels.length ? 'Adjust your search or status filter.' : 'Connect a Pterodactyl panel to start monitoring its worker.'}</p><button class="button button-primary" data-open-modal="add-panel-modal">＋ Add panel</button></div>`;
}

function statusBadge(status) {
  return `<span class="status-badge ${safeText(status)}">${safeText(status)}</span>`;
}

function renderJobRow(job) {
  const panel = getPanel(job.panelId);
  const target = job.url || job.targetUrl || '';
  const created = job.createdAt || job.created_at;
  return `<tr><td><div class="table-primary"><strong>${safeText(job.id?.slice(0, 12) || 'Job')}</strong><small title="${safeText(target)}">${safeText(target.slice(0, 54))}${target.length > 54 ? '…' : ''}</small></div></td><td>${safeText(job.panelName || panel?.name || 'Unknown panel')}</td><td>${safeText(job.engine || '—')}</td><td>${statusBadge(job.status || 'unknown')}</td><td>${safeText(formatDate(created))}</td><td><div class="row-actions"><button class="button button-quiet button-small" data-job-action="inspect" data-panel-id="${safeText(job.panelId)}" data-job-id="${safeText(job.id)}">Inspect</button>${['queued','running'].includes(job.status) ? `<button class="button button-danger-quiet button-small" data-job-action="cancel" data-panel-id="${safeText(job.panelId)}" data-job-id="${safeText(job.id)}">Cancel</button>` : ''}${['failed','interrupted','cancelled'].includes(job.status) ? `<button class="button button-secondary button-small" data-job-action="retry" data-panel-id="${safeText(job.panelId)}" data-job-id="${safeText(job.id)}">Retry</button>` : ''}</div></td></tr>`;
}

function renderJobs() {
  const filterPanel = $('#job-panel-filter')?.value || 'all';
  const filterStatus = $('#job-status-filter')?.value || 'all';
  const visible = state.jobs.filter(job => (filterPanel === 'all' || job.panelId === filterPanel) && (filterStatus === 'all' || job.status === filterStatus));
  $('#jobs-table').innerHTML = visible.length ? visible.map(renderJobRow).join('') : '<tr><td colspan="6" class="table-empty">No jobs match the selected filters. Run a job from Scraper Studio.</td></tr>';
  const count = status => state.jobs.filter(job => job.status === status).length;
  $('#jobs-running').textContent = count('running');
  $('#jobs-queued').textContent = count('queued');
  $('#jobs-completed').textContent = count('completed');
  $('#jobs-failed').textContent = count('failed') + count('interrupted');
}

function renderResults() {
  const completed = state.jobs.filter(job => job.status === 'completed' && job.result);
  $('#results-grid').innerHTML = completed.length ? completed.map(job => {
    const result = job.result || job.resultSummary || {};
    return `<article class="result-card"><h3>${safeText(result.title || job.url)}</h3><p>${safeText(result.description || result.title || 'Completed extraction. Open the job to inspect its files and metadata.')}</p><div class="result-meta"><span>${safeText(job.panelName)}</span><span>${safeText(result.actualEngine || job.engine)}</span><span>${safeText(formatDate(job.finishedAt))}</span><button class="text-button" data-job-action="inspect" data-panel-id="${safeText(job.panelId)}" data-job-id="${safeText(job.id)}">Open result ↗</button></div></article>`;
  }).join('') : '<div class="large-empty-state"><div class="empty-illustration">▧</div><h3>No extraction results yet</h3><p>Completed results reported by reachable workers appear here.</p><button class="button button-primary" data-open-view="studio">Start a scraping job</button></div>';
}

function renderOverview() {
  const online = state.panels.filter(panel => panel.workerStatus === 'online').length;
  const running = state.jobs.filter(job => job.status === 'running').length;
  const queued = state.jobs.filter(job => job.status === 'queued').length;
  const completed = state.jobs.filter(job => job.status === 'completed').length;
  const slots = state.panels.length * 2;
  $('#metric-panels').innerHTML = `${state.panels.length} <small>/ ${online} online</small>`;
  $('#metric-running').innerHTML = `${running} <small>/ ${slots} slots</small>`;
  $('#metric-queued').textContent = queued;
  $('#metric-completed').textContent = completed;
  $('#metric-panels-track').style.width = state.panels.length ? `${online / state.panels.length * 100}%` : '0%';
  $('#metric-running-track').style.width = slots ? `${Math.min(100, running / slots * 100)}%` : '0%';
  $('#metric-panels-caption').textContent = state.panels.length ? `${online} responding worker(s)` : 'No panels added';
  $('#last-updated').textContent = state.lastUpdated ? `UPDATED ${state.lastUpdated.toLocaleTimeString()}` : 'WAITING FOR PANEL DATA';
  $('#overview-panels').innerHTML = state.panels.length ? `<div class="panels-grid">${state.panels.slice(0, 4).map(renderPanelMini).join('')}</div>` : '<div class="panel-list-empty"><div class="empty-illustration">▤</div><h3>Your panel network starts here</h3><p>Add your first Pterodactyl panel to begin monitoring worker health and running scraping jobs.</p><button class="button button-primary" data-open-modal="add-panel-modal">＋ Connect a panel</button></div>';
  const recent = state.jobs.slice(0, 6);
  $('#overview-jobs').innerHTML = recent.length ? recent.map(job => `<tr><td><div class="table-primary"><strong>${safeText(job.id.slice(0, 12))}</strong><small>${safeText((job.url || '').slice(0, 50))}</small></div></td><td>${safeText(job.panelName || getPanel(job.panelId)?.name || '—')}</td><td>${safeText(job.engine || '—')}</td><td>${statusBadge(job.status)}</td><td>${safeText(formatDate(job.createdAt))}</td><td><button class="text-button" data-job-action="inspect" data-panel-id="${safeText(job.panelId)}" data-job-id="${safeText(job.id)}">Inspect ↗</button></td></tr>`).join('') : '<tr><td colspan="6" class="table-empty">Connect a panel and run your first browser test.</td></tr>';
}

function renderAll() {
  renderPanelSelects();
  renderOverview();
  renderPanels();
  renderJobs();
  renderResults();
}

/* Logs and local registry import/export. */
async function refreshLogs() {
  const panel = getPanel($('#logs-panel').value);
  if (!panel) return toast('Select a panel to view its logs.', 'error');
  try {
    const response = await workerRequest(panel, '/v1/logs', 'GET');
    state.logs = response.lines || [];
    $('#logs-panel-label').textContent = panel.name.toUpperCase();
    $('#logs-output').innerHTML = state.logs.length ? state.logs.map(line => {
      const item = typeof line === 'string' ? { timestamp: '', level: 'info', message: line } : line;
      return `<div class="logs-line"><time>${safeText(item.timestamp || '')}</time><span class="level ${safeText(item.level || 'info')}">${safeText((item.level || 'info').toUpperCase())}</span><p>${safeText(item.message || JSON.stringify(item))}</p></div>`;
    }).join('') : '<div class="logs-empty"><span>⌁</span><strong>No worker logs found</strong><p>The worker has not written a log file yet.</p></div>';
  } catch (error) { toast(error.message, 'error'); }
}

function exportRegistry() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (!saved) return toast('There is no panel registry to export.', 'error');
  const blob = new Blob([JSON.stringify({ app: 'DEVZIKKY', version: 1, encryptedRegistry: JSON.parse(saved) }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'DEVZIKKY-encrypted-panel-registry.json';
  anchor.click();
  URL.revokeObjectURL(url);
}

async function importRegistry(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const packageData = JSON.parse(await file.text());
    const encrypted = packageData.encryptedRegistry || packageData;
    const panels = await decryptRegistry(state.accessKey, encrypted);
    state.panels = panels;
    await encryptRegistry();
    renderAll();
    toast(`Imported ${panels.length} encrypted panel record(s).`);
  } catch (error) {
    toast(`Registry import failed: ${error.message}`, 'error');
  } finally {
    event.target.value = '';
  }
}

async function clearRegistry() {
  if (!window.confirm('Remove all saved panel records from this browser? This does not delete any panel-side files or databases.')) return;
  state.panels = [];
  state.jobs = [];
  localStorage.removeItem(STORAGE_KEY);
  renderAll();
  toast('Local panel registry cleared. Pterodactyl data was not changed.');
}

/* Delegated button actions keep the HTML readable and the event model modular. */
function bindEvents() {
  $('#login-form').addEventListener('submit', login);
  $('#logout-button').addEventListener('click', logout);
  $('#add-panel-form').addEventListener('submit', addPanel);
  $('#trust-fingerprint').addEventListener('click', trustFingerprint);
  $('#copy-fingerprint').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#observed-fingerprint').textContent); toast('Fingerprint copied.'); }
    catch { toast('Clipboard access is unavailable.', 'error'); }
  });
  $('#launch-job').addEventListener('click', async () => {
    const button = $('#launch-job');
    button.disabled = true;
    try { await submitJob(); }
    catch (error) { toast(error.message, 'error'); }
    finally { button.disabled = false; }
  });
  $('#example-smoke-test').addEventListener('click', runSmokeTest);
  $('#use-google-url').addEventListener('click', () => {
    $('#job-url').value = 'https://www.google.com';
    $('#job-url').focus();
    toast('Google URL filled. Configure extraction and click Launch scraping job.');
  });
  $('#clear-url').addEventListener('click', () => { $('#job-url').value = ''; $('#job-url').focus(); });
  $('#refresh-all').addEventListener('click', refreshAll);
  $('#refresh-jobs').addEventListener('click', refreshAll);
  $('#refresh-results').addEventListener('click', refreshAll);
  $('#test-all-panels').addEventListener('click', checkAllPanels);
  $('#panel-search').addEventListener('input', renderPanels);
  $('#panel-status-filter').addEventListener('change', renderPanels);
  $('#job-panel-filter').addEventListener('change', renderJobs);
  $('#job-status-filter').addEventListener('change', renderJobs);
  $('#job-panel').addEventListener('change', updateSelectedPanelStatus);
  $('#deploy-worker').addEventListener('click', deployWorker);
  $('#worker-zip').addEventListener('change', event => { $('#selected-zip-name').textContent = event.target.files?.[0]?.name || 'No file selected'; });
  $('#refresh-logs').addEventListener('click', refreshLogs);
  $('#copy-logs').addEventListener('click', async () => {
    const text = state.logs.map(item => typeof item === 'string' ? item : JSON.stringify(item)).join('\n');
    try { await navigator.clipboard.writeText(text); toast('Visible worker logs copied.'); }
    catch { toast('Clipboard permission denied.', 'error'); }
  });
  $('#export-panels').addEventListener('click', exportRegistry);
  $('#import-panels').addEventListener('change', importRegistry);
  $('#clear-panels').addEventListener('click', clearRegistry);
  $('#download-job-result').addEventListener('click', downloadSelectedResult);
  $('#download-job-zip').addEventListener('click', downloadSelectedZip);
  $('#request-method').addEventListener('change', () => {
    $('#post-request-fields').hidden = $('#request-method').value !== 'POST';
  });
  $('#sidebar-collapse').addEventListener('click', () => $('#app-shell').classList.toggle('sidebar-collapsed'));
  $('#mobile-menu').addEventListener('click', () => $('#sidebar').classList.toggle('mobile-open'));
  $('#matrix-toggle').addEventListener('change', event => {
    state.matrixEnabled = event.target.checked;
    localStorage.setItem('devzikky.matrix', String(state.matrixEnabled));
    $('#matrix-canvas').style.display = state.matrixEnabled ? '' : 'none';
  });
  $('#motion-toggle').addEventListener('change', event => {
    state.reducedMotion = event.target.checked;
    localStorage.setItem('devzikky.motion', String(state.reducedMotion));
    document.documentElement.classList.toggle('reduce-motion', state.reducedMotion);
  });

  document.addEventListener('click', async event => {
    const nav = event.target.closest('[data-view]');
    if (nav) goToPage(nav.dataset.view);
    const openView = event.target.closest('[data-open-view]');
    if (openView) goToPage(openView.dataset.openView);
    const open = event.target.closest('[data-open-modal]');
    if (open) openModal(open.dataset.openModal);
    const close = event.target.closest('[data-close-modal]');
    if (close) closeModal(close.closest('.modal-backdrop'));
    const theme = event.target.closest('[data-theme-toggle]');
    if (theme) setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    const setThemeButton = event.target.closest('[data-set-theme]');
    if (setThemeButton) setTheme(setThemeButton.dataset.setTheme);

    const panelAction = event.target.closest('[data-panel-action]');
    if (panelAction) {
      const id = panelAction.dataset.panelId;
      const panel = getPanel(id);
      if (!panel) return;
      if (panelAction.dataset.panelAction === 'sftp') await testPanelSftp(id);
      if (panelAction.dataset.panelAction === 'worker') await checkPanel(id);
      if (panelAction.dataset.panelAction === 'remove') await removePanel(id);
      if (panelAction.dataset.panelAction === 'deploy') { goToPage('deployments'); $('#deploy-panel').value = id; }
    }

    const jobAction = event.target.closest('[data-job-action]');
    if (jobAction) {
      if (jobAction.dataset.jobAction === 'inspect') await inspectJob(jobAction.dataset.panelId, jobAction.dataset.jobId);
      if (jobAction.dataset.jobAction === 'cancel') await cancelJob(jobAction.dataset.panelId, jobAction.dataset.jobId);
      if (jobAction.dataset.jobAction === 'retry') {
        const panel = getPanel(jobAction.dataset.panelId);
        try {
          const result = await workerRequest(panel, `/v1/jobs/${jobAction.dataset.jobId}/retry`, 'POST', {});
          toast(`Retry ${result.job.id.slice(0, 8)} queued on ${panel.name}.`);
          await refreshAll();
        } catch (error) { toast(error.message, 'error'); }
      }
    }

    if (event.target.classList.contains('modal-backdrop')) closeModal(event.target);
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') $$('.modal-backdrop.is-open').forEach(closeModal);
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      goToPage('studio');
      $('#job-url').focus();
    }
  });

  $$('input[name="engine"]').forEach(input => input.addEventListener('change', () => {
    $$('.engine-option').forEach(option => option.classList.toggle('is-selected', option.querySelector('input').checked));
  }));
}

/* Matrix rain canvas: decorative only, automatically pauses when hidden. */
function startMatrix() {
  const canvas = $('#matrix-canvas');
  const context = canvas.getContext('2d');
  if (!context) return;
  const glyphs = '01DEVZIKKYアイウエオカキクケコサシスセソタチツテト';
  let width = 0;
  let height = 0;
  let columns = [];
  let frame = 0;

  function resize() {
    const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * ratio);
    canvas.height = Math.floor(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const count = Math.ceil(width / 19);
    columns = Array.from({ length: count }, () => Math.random() * (height / 18));
  }

  function draw() {
    if (!state.matrixEnabled || document.hidden || state.reducedMotion) {
      frame = requestAnimationFrame(draw);
      return;
    }
    context.fillStyle = document.documentElement.dataset.theme === 'light' ? 'rgba(245,250,255,.2)' : 'rgba(7,12,22,.12)';
    context.fillRect(0, 0, width, height);
    context.font = '11px DM Mono, monospace';
    for (let index = 0; index < columns.length; index += 1) {
      const char = glyphs[Math.floor(Math.random() * glyphs.length)];
      context.fillStyle = `rgba(62, 218, 206, ${0.1 + Math.random() * 0.22})`;
      context.fillText(char, index * 19, columns[index] * 18);
      if (columns[index] * 18 > height && Math.random() > .98) columns[index] = 0;
      columns[index] += .24 + Math.random() * .3;
    }
    frame = requestAnimationFrame(draw);
  }
  window.addEventListener('resize', resize, { passive: true });
  resize();
  draw();
  window.addEventListener('beforeunload', () => cancelAnimationFrame(frame));
}

function startPolling() {
  stopPolling();
  state.refreshTimer = window.setInterval(() => {
    if (!document.hidden) refreshAll();
  }, 15000);
}

function stopPolling() {
  if (state.refreshTimer) window.clearInterval(state.refreshTimer);
  state.refreshTimer = null;
}

function initialize() {
  configureTheme();
  bindEvents();
  startMatrix();
}

initialize();
