let setCounter = 0;
let urlCounters = {};
let eventSource = null;
let isProcessing = false;

// SSE connection (established on page load)
function connectSSE() {
  if (eventSource) eventSource.close();
  eventSource = new EventSource('/api/events');
  eventSource.onmessage = (e) => handleEvent(JSON.parse(e.data));
  eventSource.onerror = () => setTimeout(connectSSE, 3000);
}

function handleEvent(data) {
  switch (data.type) {
    case 'start':
      logEntry('info', `Starting — ${data.totalSets} set(s), ${data.totalImages} image(s)`);
      break;
    case 'set_start':
      logEntry('info', `Set "${data.label}" → ${data.total} image(s)`);
      setCardState(data.label, 'processing');
      break;
    case 'image_start':
      logEntry('downloading', `[${data.label}] #${data.seq} Downloading… ${truncateUrl(data.url)}`);
      setUrlStatus(data.label, data.seq, 'downloading');
      break;
    case 'image_progress':
      replaceLastLog('processing', `[${data.label}] #${data.seq} Processing…`);
      setUrlStatus(data.label, data.seq, 'processing');
      break;
    case 'image_done': {
      const { original: o, output: out } = data.result;
      const resized = o.width !== out.width || o.height !== out.height;
      const dims = resized ? `${o.width}×${o.height} → ${out.width}×${out.height}` : `${out.width}×${out.height}`;
      const sizeKB = (out.size / 1024).toFixed(1);
      replaceLastLog('success', `[${data.label}] #${data.seq} Done — ${dims}, ${sizeKB} KB → ${data.filename}`);
      setUrlStatus(data.label, data.seq, 'done');
      break;
    }
    case 'image_error':
      replaceLastLog('error', `[${data.label}] #${data.seq} Error — ${data.message}`);
      setUrlStatus(data.label, data.seq, 'error');
      setCardState(data.label, 'error');
      break;
    case 'image_skip':
      break;
    case 'set_done':
      logEntry('info', `Set "${data.label}" complete → ${data.setDir}`);
      setCardDone(data.label);
      break;
    case 'set_error':
      logEntry('error', `Set "${data.label}" — ${data.message}`);
      setCardState(data.label, 'error');
      break;
    case 'complete':
      logEntry('complete', 'All sets processed.');
      setProcessing(false);
      break;
  }
}

// ── Set management ────────────────────────────────────────────────────────────

function addSet() {
  const id = ++setCounter;
  urlCounters[id] = 0;

  const card = document.createElement('div');
  card.className = 'set-card';
  card.id = `set-${id}`;
  card.dataset.label = '';

  card.innerHTML = `
    <div class="set-card-header">
      <span class="set-badge">SET ${id}</span>
      <input
        type="text"
        class="set-label-input"
        placeholder="Label (e.g. living-room)"
        oninput="updateSetBadge(${id}, this.value)"
        id="label-${id}"
      >
      <button class="btn-icon" title="Remove set" onclick="removeSet(${id})">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
          <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </button>
    </div>
    <div class="url-list" id="urls-${id}"></div>
    <div class="set-card-footer">
      <button class="add-url-btn" onclick="addUrl(${id})">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
          <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
        </svg>
        Add URL
      </button>
      <span class="set-status-strip" id="set-status-${id}"></span>
    </div>
  `;

  document.getElementById('sets-container').appendChild(card);
  addUrl(id);
  updateCounts();
}

function removeSet(id) {
  const el = document.getElementById(`set-${id}`);
  if (el) el.remove();
  delete urlCounters[id];
  updateCounts();
}

function addUrl(setId) {
  const uid = ++urlCounters[setId];
  const list = document.getElementById(`urls-${setId}`);

  const item = document.createElement('div');
  item.className = 'url-item';
  item.id = `url-${setId}-${uid}`;
  item.dataset.seq = uid;

  item.innerHTML = `
    <span class="url-seq">${uid}</span>
    <input
      type="url"
      class="url-input"
      placeholder="https://example.com/image.jpg"
      spellcheck="false"
      id="url-input-${setId}-${uid}"
    >
    <span class="url-status" id="url-status-${setId}-${uid}"></span>
    <button class="btn-icon" title="Remove URL" onclick="removeUrl(${setId}, ${uid})">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
      </svg>
    </button>
  `;

  list.appendChild(item);
  item.querySelector('input').focus();
}

function removeUrl(setId, uid) {
  const el = document.getElementById(`url-${setId}-${uid}`);
  if (el) el.remove();
  renumberUrls(setId);
}

function renumberUrls(setId) {
  const list = document.getElementById(`urls-${setId}`);
  if (!list) return;
  list.querySelectorAll('.url-item').forEach((item, i) => {
    item.querySelector('.url-seq').textContent = i + 1;
    item.dataset.seq = i + 1;
  });
}

function updateSetBadge(id, value) {
  const card = document.getElementById(`set-${id}`);
  if (card) card.dataset.label = value.trim();
}

function updateCounts() {
  const cards = document.querySelectorAll('.set-card');
  const n = cards.length;
  document.getElementById('setCount').textContent = `${n} set${n !== 1 ? 's' : ''}`;
  document.getElementById('clearBtn').style.display = n > 0 ? '' : 'none';
}

function clearAll() {
  document.getElementById('sets-container').innerHTML = '';
  setCounter = 0;
  urlCounters = {};
  updateCounts();
}

// ── Processing ────────────────────────────────────────────────────────────────

async function startProcessing() {
  if (isProcessing) return;

  const sets = collectSets();
  if (!sets) return;

  showProgress();
  clearLog();
  resetCardStates();
  setProcessing(true);

  try {
    const outputDir = document.getElementById('outputDir').value.trim() || './output';
    const res = await fetch('/api/process', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sets, outputDir }),
    });

    if (!res.ok) {
      const err = await res.json();
      logEntry('error', `Server error: ${err.error}`);
      setProcessing(false);
    }
  } catch (err) {
    logEntry('error', `Request failed: ${err.message}`);
    setProcessing(false);
  }
}

function collectSets() {
  const cards = document.querySelectorAll('.set-card');
  if (cards.length === 0) {
    alert('Add at least one image set.');
    return null;
  }

  const sets = [];
  for (const card of cards) {
    const label = card.querySelector('.set-label-input').value.trim();
    if (!label) {
      alert('All sets need a label.');
      card.querySelector('.set-label-input').focus();
      return null;
    }

    const urlInputs = card.querySelectorAll('.url-input');
    const urls = Array.from(urlInputs)
      .map(i => i.value.trim())
      .filter(Boolean);

    if (urls.length === 0) {
      alert(`Set "${label}" has no URLs.`);
      return null;
    }

    sets.push({ label, urls });
  }
  return sets;
}

function setProcessing(active) {
  isProcessing = active;
  const btn = document.getElementById('processBtn');
  btn.disabled = active;
  btn.innerHTML = active
    ? `<span class="spinner"></span> Processing…`
    : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <polygon points="5 3 19 12 5 21 5 3"/>
       </svg> Start Processing`;
}

// ── DOM state helpers ─────────────────────────────────────────────────────────

function setCardState(label, state) {
  const card = findCardByLabel(label);
  if (!card) return;
  card.classList.remove('processing', 'done', 'error');
  card.classList.add(state);
  const strip = card.querySelector('.set-status-strip');
  if (strip) {
    strip.className = `set-status-strip ${state}`;
    strip.textContent = state === 'processing' ? 'Processing…' : '';
  }
}

function setCardDone(label) {
  const card = findCardByLabel(label);
  if (!card) return;
  const hasError = card.classList.contains('error');
  if (!hasError) {
    card.classList.remove('processing');
    card.classList.add('done');
  }
  const urlItems = card.querySelectorAll('.url-item');
  const done = card.querySelectorAll('[data-state="done"]').length;
  const errors = card.querySelectorAll('[data-state="error"]').length;
  const strip = card.querySelector('.set-status-strip');
  if (strip) {
    strip.className = `set-status-strip ${hasError ? 'error' : 'done'}`;
    strip.textContent = hasError
      ? `${errors} error(s)`
      : `${urlItems.length} image(s) saved`;
  }
}

function setUrlStatus(label, seq, state) {
  const card = findCardByLabel(label);
  if (!card) return;
  const items = card.querySelectorAll('.url-item');
  const item = items[seq - 1];
  if (!item) return;

  item.dataset.state = state;
  const statusEl = item.querySelector('.url-status');
  if (!statusEl) return;

  const icons = {
    downloading: '<span class="spinner"></span>',
    processing:  '<span style="color:var(--warning)">⟳</span>',
    done:        '<span style="color:var(--success)">✓</span>',
    error:       '<span style="color:var(--error)">✗</span>',
  };
  statusEl.innerHTML = icons[state] || '';
}

function resetCardStates() {
  document.querySelectorAll('.set-card').forEach(card => {
    card.classList.remove('processing', 'done', 'error');
    card.querySelectorAll('.url-status').forEach(el => (el.innerHTML = ''));
    card.querySelectorAll('.url-item').forEach(el => delete el.dataset.state);
    const strip = card.querySelector('.set-status-strip');
    if (strip) { strip.className = 'set-status-strip'; strip.textContent = ''; }
  });
}

function findCardByLabel(label) {
  return [...document.querySelectorAll('.set-card')].find(
    c => c.querySelector('.set-label-input')?.value.trim() === label
  );
}

// ── Progress log ──────────────────────────────────────────────────────────────

const LOG_ICONS = {
  info:        '<span style="color:var(--text-muted)">·</span>',
  downloading: '<span style="color:var(--accent)">↓</span>',
  processing:  '<span style="color:var(--warning)">⟳</span>',
  success:     '<span style="color:var(--success)">✓</span>',
  error:       '<span style="color:var(--error)">✗</span>',
  complete:    '<span style="color:var(--success)">★</span>',
};

function logEntry(type, text) {
  const log = document.getElementById('progressLog');
  const now = new Date().toTimeString().slice(0, 8);
  const entry = document.createElement('div');
  entry.className = 'log-entry';
  entry.dataset.type = type;
  entry.innerHTML = `
    <span class="log-time">${now}</span>
    <span class="log-icon">${LOG_ICONS[type] || '·'}</span>
    <span class="log-text ${type}">${escapeHtml(text)}</span>
  `;
  log.appendChild(entry);
  log.scrollTop = log.scrollHeight;
}

function replaceLastLog(type, text) {
  const log = document.getElementById('progressLog');
  const last = log.lastElementChild;
  if (last && (last.dataset.type === 'downloading' || last.dataset.type === 'processing')) {
    last.remove();
  }
  logEntry(type, text);
}

function clearLog() {
  document.getElementById('progressLog').innerHTML = '';
}

function showProgress() {
  document.getElementById('progressSection').style.display = '';
}

function truncateUrl(url) {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/');
    return u.hostname + '/…/' + parts[parts.length - 1];
  } catch {
    return url.length > 60 ? url.slice(0, 60) + '…' : url;
  }
}

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ── Init ──────────────────────────────────────────────────────────────────────

connectSSE();
addSet();
