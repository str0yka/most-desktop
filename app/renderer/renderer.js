'use strict';

const vpnClient = window.vpn;
const accentButtons = Array.from(document.querySelectorAll('.window-accent'));
const app = document.querySelector('#app');
const connection = document.querySelector('#connection');
const statusAnnouncement = document.querySelector('#connection-status');
const connectionButton = document.querySelector('#connection-button');
const connectionError = document.querySelector('#connection-error');
const elapsed = document.querySelector('#elapsed');
const subscriptionTrigger = document.querySelector('#subscription-trigger');
const subscriptionLabel = document.querySelector('#subscription-label');
const inlineImport = document.querySelector('#inline-import');
const importTitle = document.querySelector('#import-title');
const subscriptionForm = document.querySelector('#import-form');
const subscriptionUrl = document.querySelector('#subscription');
const importButton = document.querySelector('#import-button');
const importError = document.querySelector('#subscription-error');
const serverPanel = document.querySelector('#server-panel');
const serverDetail = document.querySelector('#server-detail');
const latencyButton = document.querySelector('#check-latency');
const latencyAnnouncement = document.querySelector('#latency-announcement');
const serverChoices = document.querySelector('#server-choices');
const serverList = document.querySelector('#server-list');
const serverError = document.querySelector('#server-error');
const rowTemplate = document.querySelector('#server-row');

const views = {
  loading: { title: 'Checking VPN status…', action: 'Connect VPN', appearance: 'off' },
  disconnected: { title: 'Disconnected', action: 'Connect VPN', appearance: 'off' },
  connecting: { title: 'Connecting…', action: 'Cancel connection', appearance: 'connecting' },
  connected: { title: 'Connected', action: 'Disconnect VPN', appearance: 'on' },
  disconnecting: { title: 'Disconnecting…', action: 'Disconnecting…', appearance: 'disconnecting' },
  error: { title: 'VPN error', action: 'Connect VPN', appearance: 'off' },
  unavailable: { title: 'VPN status unavailable', action: 'Connect VPN', appearance: 'off' },
};

const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
const regionNames = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
const emoji = /\p{RGI_Emoji}|\p{Emoji_Presentation}|[0-9#*]\u20e3/v;
const regionalFlag = /^\p{RGI_Emoji_Flag_Sequence}$/v;
const latencyDescriptions = {
  queued: 'Waiting to check latency.',
  checking: 'Checking latency.',
  unavailable: 'Latency unavailable.',
};

const errors = { connection: '', import: '', select: '', latency: '' };
const serverRows = new Map();
let state = null;
let revision = -1;
let workerUnavailable = false;
let pending = null;
let latencyRequestPending = false;
let wasCheckingLatency = false;
let checkedLatencies = 0;
let importOpen = false;
let renderedServers = '';

function setAccent(accent) {
  document.body.dataset.accent = accent;
  for (const button of accentButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.accent === accent));
  }
}

function initializeAccent() {
  const storageKey = 'most.accent';
  try {
    const savedAccent = localStorage.getItem(storageKey);
    if (accentButtons.some((button) => button.dataset.accent === savedAccent)) {
      setAccent(savedAccent);
    }
  } catch {}

  for (const button of accentButtons) {
    button.addEventListener('click', () => {
      const accent = button.dataset.accent;
      setAccent(accent);
      try {
        localStorage.setItem(storageKey, accent);
      } catch {}
    });
  }
}

function show(element, message) {
  if (element.textContent !== message) element.textContent = message;
  element.hidden = !message;
}

function serverLocation(name) {
  for (const { segment, index } of graphemes.segment(name)) {
    if (!emoji.test(segment) || segment.includes('\uFE0E')) continue;
    if (!regionalFlag.test(segment)) break;

    const country = Array.from(segment, (letter) =>
      String.fromCharCode(letter.codePointAt(0) - 0x1F1E6 + 65)).join('');
    const text = (name.slice(0, index) + name.slice(index + segment.length)).trim();
    return { name: text, country };
  }
  return { name };
}

function serverProtocol({ protocol, transport, security }) {
  const network = transport?.trim().toUpperCase();
  return [protocol?.trim().toUpperCase(), network === 'RAW' ? 'TCP' : network, security?.trim().toUpperCase()]
    .filter(Boolean).join(' / ');
}

function isLatencyComplete(result) {
  return result?.status === 'success' || result?.status === 'unavailable';
}

function showLatencyProgress(serverCount) {
  show(serverDetail, `${checkedLatencies} / ${serverCount} checked`);
}

function renderLatency(row, result, running) {
  const status = result?.status ?? (running ? 'queued' : 'idle');
  let kind = status;
  let value = '';
  let description = latencyDescriptions[status] ?? '';
  if (status === 'success') {
    const { milliseconds } = result;
    kind = milliseconds < 250 ? 'fast' : milliseconds < 1000 ? 'medium' : 'slow';
    value = `${milliseconds}ms`;
    description = `Latency ${milliseconds} ms (${kind}).`;
  } else if (status === 'unavailable') {
    value = 'n/a';
  } else if (running) {
    value = '…';
  }

  const indicator = row.querySelector('.next-latency');
  const label = row.querySelector('.latency-value');
  const detail = row.querySelector('.latency-description');
  if (indicator.dataset.status !== kind) indicator.dataset.status = kind;
  if (label.textContent !== value) label.textContent = value;
  if (detail.textContent !== description) detail.textContent = description;
}

function renderServers(servers, selectedId, latency) {
  const signature = JSON.stringify(servers);
  if (signature !== renderedServers) {
    renderedServers = signature;
    serverRows.clear();
    const rows = document.createDocumentFragment();

    for (const [index, server] of servers.entries()) {
      const row = rowTemplate.content.cloneNode(true);
      const radio = row.querySelector('input');
      const detail = row.querySelector('.latency-description');
      detail.id = `server-latency-${index}`;
      radio.setAttribute('aria-describedby', detail.id);
      radio.value = server.id;
      serverRows.set(server.id, radio);
      const location = serverLocation(server.name?.trim() || '');
      const name = row.querySelector('.next-country');
      name.textContent = location.name || 'Server ' + (index + 1);
      name.title = name.textContent;

      if (location.country) {
        const placeholder = row.querySelector('.server-icon');
        const flag = new Image();
        const countryName = regionNames.of(location.country);
        flag.className = 'server-flag';
        flag.alt = countryName === location.name ? '' : countryName || '';
        flag.addEventListener('load', () => placeholder.replaceWith(flag), { once: true });
        flag.src = 'flags/' + location.country.toLowerCase() + '.svg';
      }

      const protocol = row.querySelector('.next-city');
      show(protocol, serverProtocol(server));
      protocol.title = protocol.textContent;
      rows.append(row);
    }

    serverList.replaceChildren(rows);
  }

  checkedLatencies = 0;
  for (const [id, radio] of serverRows) {
    radio.checked = id === selectedId;
    const result = latency?.results?.[id];
    renderLatency(radio.parentElement, result, latency?.running);
    if (isLatencyComplete(result)) checkedLatencies++;
  }
}

function updateTimer() {
  const connected = state?.status === 'connected';
  const started = connected ? Date.parse(state.connectedAt) : NaN;
  elapsed.hidden = connected && !Number.isFinite(started);
  if (!Number.isFinite(started)) return;

  const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000));
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const text = parts.map((part) => String(part).padStart(2, '0')).join(':');
  if (elapsed.textContent !== text) {
    elapsed.textContent = text;
    elapsed.dateTime = 'PT' + seconds + 'S';
  }
}

function closeImport() {
  importOpen = false;
  subscriptionForm.reset();
  errors.import = '';
}

function render() {
  const status = state?.status ?? (errors.connection ? 'unavailable' : 'loading');
  const switching = status === 'stoppingForSwitch' || status === 'connectingForSwitch';
  const view = views[switching ? 'disconnecting' : status];
  const servers = state?.servers ?? [];
  const hasServers = servers.length > 0;
  const hasSelection = servers.some(({ id }) => id === state?.selectedId);
  const canEdit = status === 'disconnected' || status === 'error';
  const canImport = canEdit && !pending;
  const canSelect = status === 'connected' ? !pending : canEdit && (!pending || pending === 'select');
  const latency = state?.latency;
  const checkingLatency = Boolean(latency?.running);

  if (app.dataset.status !== view.appearance) app.dataset.status = view.appearance;
  app.dataset.connectionStatus = status;
  if (statusAnnouncement.textContent !== view.title) statusAnnouncement.textContent = view.title;
  connectionButton.setAttribute('aria-label', view.action);
  if (switching) connectionButton.removeAttribute('title');
  else connectionButton.title = view.action;

  const powerDisabled = Boolean(pending) ||
    !(status === 'connected' || status === 'connecting' || (canEdit && hasSelection));
  if (powerDisabled && document.activeElement === connectionButton) connection.focus({ preventScroll: true });
  connectionButton.disabled = powerDisabled;
  if (!powerDisabled && document.activeElement === connection) connectionButton.focus({ preventScroll: true });
  show(connectionError, errors.connection || state?.error || '');
  updateTimer();

  if (importOpen && !canEdit) closeImport();
  const subscriptionAction = hasServers ? 'Replace subscription' : 'Add subscription';
  const triggerLabel = importOpen ? 'Close subscription form' : subscriptionAction;
  subscriptionLabel.textContent = importOpen ? 'Close form' : subscriptionAction;
  subscriptionLabel.hidden = hasServers;
  subscriptionTrigger.setAttribute('aria-label', triggerLabel);
  subscriptionTrigger.setAttribute('aria-expanded', String(importOpen));
  subscriptionTrigger.title = triggerLabel;
  subscriptionTrigger.disabled = !canImport;
  inlineImport.dataset.open = String(importOpen);
  inlineImport.inert = !importOpen;
  importTitle.textContent = subscriptionAction;
  subscriptionUrl.disabled = !canEdit;
  subscriptionUrl.readOnly = Boolean(pending);
  subscriptionUrl.setAttribute('aria-invalid', String(Boolean(errors.import)));
  subscriptionForm.setAttribute('aria-busy', String(pending === 'import'));
  importButton.disabled = !canImport || !subscriptionUrl.value.trim();
  importButton.textContent = pending === 'import' ? 'Loading subscription…' : subscriptionAction;
  show(importError, errors.import);

  const detail = status === 'loading' ? 'Loading servers…'
    : status === 'unavailable' ? 'Server list unavailable.'
      : !hasServers ? 'No servers yet' : '';
  serverPanel.hidden = !hasServers;
  serverChoices.disabled = !canSelect;
  renderServers(servers, state?.selectedId, latency);

  latencyButton.disabled = !hasServers || workerUnavailable || latencyRequestPending || checkingLatency || pending === 'import';
  if (checkingLatency) showLatencyProgress(servers.length);
  else show(serverDetail, detail);
  if (checkingLatency !== wasCheckingLatency) {
    wasCheckingLatency = checkingLatency;
    latencyAnnouncement.textContent = checkingLatency ? 'Checking server latency.'
      : latency ? 'Server latency check complete.' : '';
  }
  show(serverError, errors.select || errors.latency);
}

function errorMessage(error, fallback) {
  const message = error?.message?.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
  return message || fallback;
}

function applySnapshot(snapshot) {
  if (snapshot.revision <= revision) return false;
  revision = snapshot.revision;
  const { latency } = snapshot.state;
  state = latency?.running
    ? { ...snapshot.state, latency: { ...latency, results: { ...latency.results } } }
    : snapshot.state;
  workerUnavailable = Boolean(snapshot.workerUnavailable);
  return true;
}

function applyLatencyUpdate(update) {
  if (update.revision <= revision || !state?.latency?.running) return;
  const { serverId, result } = update.latencyUpdate;
  const radio = serverRows.get(serverId);
  if (!radio) return;

  revision = update.revision;
  const { results } = state.latency;
  const wasComplete = isLatencyComplete(results[serverId]);
  results[serverId] = result;
  checkedLatencies += Number(isLatencyComplete(result)) - Number(wasComplete);
  renderLatency(radio.parentElement, result, true);
  showLatencyProgress(state.servers.length);
}

async function run(kind, action, fallback, onSuccess) {
  pending = kind;
  errors[kind] = '';
  render();

  try {
    applySnapshot(await action());
    onSuccess?.();
    return true;
  } catch (error) {
    errors[kind] = errorMessage(error, fallback);
    return false;
  } finally {
    pending = null;
    render();
  }
}

function subscriptionLinkError(address) {
  if (/^happ:\/\/crypto/i.test(address)) {
    return "Use the provider's original HTTPS subscription URL for encrypted Happ subscriptions.";
  }
  const url = URL.parse(address);
  if (/^https:\/\//i.test(address) && url?.hostname && !url.username && !url.password) return '';
  return 'Enter a provider URL that starts with https:// and has no username or password.';
}

function toggleImport() {
  if (subscriptionTrigger.disabled) return;
  if (importOpen) closeImport();
  else importOpen = true;
  render();
  (importOpen ? subscriptionUrl : subscriptionTrigger).focus();
}

async function checkLatency() {
  if (latencyButton.disabled) return;

  latencyRequestPending = true;
  errors.latency = '';
  render();
  try {
    applySnapshot(await vpnClient.checkLatency());
  } catch (error) {
    errors.latency = errorMessage(error, 'Could not check server latency.');
  } finally {
    latencyRequestPending = false;
    render();
  }
}

latencyButton.addEventListener('click', checkLatency);
subscriptionTrigger.addEventListener('click', toggleImport);
inlineImport.addEventListener('transitionend', (event) => {
  if (event.target === inlineImport && importOpen && document.activeElement === subscriptionUrl) {
    subscriptionUrl.scrollIntoView({ block: 'nearest' });
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && importOpen && !subscriptionTrigger.disabled) {
    event.preventDefault();
    toggleImport();
  }
});

subscriptionUrl.addEventListener('input', () => {
  errors.import = '';
  render();
});

subscriptionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const url = subscriptionUrl.value.trim();
  if (!importOpen || importButton.disabled) return;

  const validationError = subscriptionLinkError(url);
  if (validationError) {
    errors.import = validationError;
    render();
    subscriptionUrl.focus();
    return;
  }

  const saved = await run('import', () => vpnClient.importSubscription(url), 'Could not load the subscription.', () => {
    closeImport();
    errors.select = '';
    errors.latency = '';
  });
  const target = saved ? (connectionButton.disabled ? subscriptionTrigger : connectionButton) : subscriptionUrl;
  target.focus();
});

serverList.addEventListener('change', (event) => {
  const radio = event.target;
  if (pending || serverChoices.disabled) {
    render();
    return;
  }
  if (radio.value === state.selectedId) return;

  const selectServer = state.status === 'connected' ? vpnClient.switchServer : vpnClient.selectServer;
  void run('select', () => selectServer(radio.value), 'Could not select the server.');
});

connectionButton.addEventListener('click', () => {
  if (connectionButton.disabled) return;
  if (importOpen) closeImport();

  if (state.status === 'connected' || state.status === 'connecting') {
    void run('connection', () => vpnClient.disconnect(), 'Could not disconnect the VPN.');
  } else {
    void run('connection', () => vpnClient.connect(), 'Could not connect the VPN.');
  }
});

async function initialize() {
  if (!vpnClient) {
    errors.connection = 'Open Most through the desktop app.';
    render();
    return;
  }

  const unsubscribe = vpnClient.onState((snapshot) => {
    if (snapshot.latencyUpdate) {
      applyLatencyUpdate(snapshot);
      return;
    }
    if (!applySnapshot(snapshot)) return;
    if (!snapshot.reply && !pending) errors.connection = '';
    render();
  });
  const timer = window.setInterval(updateTimer, 1000);
  window.addEventListener('pagehide', () => {
    unsubscribe();
    window.clearInterval(timer);
  }, { once: true });

  try {
    applySnapshot(await vpnClient.getState());
  } catch (error) {
    if (!state) errors.connection = errorMessage(error, 'Could not check the VPN status.');
  }
  render();
}

initializeAccent();
void initialize();
