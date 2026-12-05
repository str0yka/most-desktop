'use strict';

const vpnClient = window.vpn;
const app = document.querySelector('#app');
const connection = document.querySelector('#connection');
const statusAnnouncement = document.querySelector('#connection-status');
const connectionButton = document.querySelector('#connection-button');
const connectionError = document.querySelector('#connection-error');
const elapsed = document.querySelector('#elapsed');
const subscriptionTrigger = document.querySelector('#subscription-trigger');
const checkAllLatencyButton = document.querySelector('#check-all-latency');
const inlineImport = document.querySelector('#inline-import');
const importTitle = document.querySelector('#import-title');
const subscriptionForm = document.querySelector('#import-form');
const subscriptionUrl = document.querySelector('#subscription');
const importButton = document.querySelector('#import-button');
const importError = document.querySelector('#subscription-error');
const subscriptionEmpty = document.querySelector('#subscription-empty');
const subscriptionList = document.querySelector('#subscription-list');
const subscriptionNotice = document.querySelector('[data-subscription-notice]');
const latencyAnnouncement = document.querySelector('#latency-announcement');
const serverError = document.querySelector('#server-error');
const cardTemplate = document.querySelector('#subscription-card');
const deleteDialog = document.querySelector('#delete-confirmation');
const deleteDescription = document.querySelector('#delete-description');
const confirmDelete = document.querySelector('#confirm-delete');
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
const cards = new Map();
const serverRows = new Map();
const subscriptionNotices = [];
let state = null;
let revision = -1;
let workerUnavailable = false;
let connectionTask = null;
let subscriptionTask = null;
let latencyRequestButton = null;
let latencyRunServerIDs = null;
let importTarget = null;
let deleteTarget = null;
let subscriptionNoticeTimer;
let nextElementId = 0;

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

function makeServerRow(server, index) {
  const row = rowTemplate.content.firstElementChild.cloneNode(true);
  const radio = row.querySelector('input');
  const detail = row.querySelector('.latency-description');
  detail.id = `server-latency-${++nextElementId}`;
  radio.setAttribute('aria-describedby', detail.id);
  radio.value = server.id;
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
  return { row, radio };
}

function makeCard(subscriptionID) {
  const root = cardTemplate.content.firstElementChild.cloneNode(true);
  const name = root.querySelector('.subscription-name');
  const ping = root.querySelector('.check-latency');
  const refresh = root.querySelector('.refresh-subscription');
  const more = root.querySelector('.subscription-more');
  const menu = root.querySelector('.subscription-menu');
  const copy = root.querySelector('.copy-subscription');
  const remove = root.querySelector('.remove-subscription');
  const links = root.querySelector('.subscription-links');
  const website = links.querySelector('.subscription-website');
  const support = links.querySelector('.subscription-support');
  const menuItems = [copy, remove];
  name.id = `subscription-name-${++nextElementId}`;
  root.setAttribute('aria-labelledby', name.id);
  menu.id = `subscription-menu-${nextElementId}`;
  more.setAttribute('popovertarget', menu.id);
  more.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (!menu.matches(':popover-open')) menu.showPopover({ source: more });
    (event.key === 'ArrowDown' ? copy : remove).focus();
  });
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') {
      menu.hidePopover();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const current = menuItems.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? menuItems.length - 1
      : (current + (event.key === 'ArrowDown' ? 1 : -1) + menuItems.length) % menuItems.length;
    menuItems[next].focus();
  });
  copy.addEventListener('click', () => {
    if (copy.getAttribute('aria-disabled') === 'true') return;
    menu.hidePopover();
    more.focus({ preventScroll: true });
    void copySubscriptionURL(subscriptionID);
  });
  remove.addEventListener('click', () => {
    menu.hidePopover();
    confirmRemoval(subscriptionID);
  });
  ping.addEventListener('click', () => void checkLatency(subscriptionID));
  refresh.addEventListener('click', () => void refreshSubscription(subscriptionID));
  website.addEventListener('click', () => void openSubscriptionLink(subscriptionID, 'website'));
  support.addEventListener('click', () => void openSubscriptionLink(subscriptionID, 'support'));

  return {
    id: subscriptionID,
    links, website, support,
    root, name, ping, refresh, more, menu, copy, remove,
    updated: root.querySelector('.subscription-updated'),
    interval: root.querySelector('.subscription-interval'),
    traffic: root.querySelector('.subscription-traffic'),
    expiry: root.querySelector('.subscription-expiry'),
    expiryDate: null,
    description: root.querySelector('.subscription-description'),
    error: root.querySelector('.subscription-error'),
    serverList: root.querySelector('.next-server-list'),
    serverIDs: [],
    signature: '',
    message: '',
  };
}

function renderServers(card, servers, canSelect, checking) {
  const signature = JSON.stringify(servers);
  let restoreFocus;
  if (signature !== card.signature) {
    card.signature = signature;
    const previouslyFocused = card.serverList.contains(document.activeElement) ? document.activeElement.value : null;
    for (const id of card.serverIDs) serverRows.delete(id);

    const list = document.createDocumentFragment();
    card.serverIDs = servers.map((server, index) => {
      const { row, radio } = makeServerRow(server, index);
      serverRows.set(server.id, { radio, card });
      list.append(row);
      return server.id;
    });
    card.serverList.replaceChildren(list);
    if (previouslyFocused) restoreFocus = serverRows.get(previouslyFocused)?.radio ?? card.name;
  }

  for (const id of card.serverIDs) {
    const { radio } = serverRows.get(id);
    radio.disabled = !canSelect;
    radio.checked = id === state.selectedId;
    const result = state.latency?.results?.[id];
    renderLatency(radio.parentElement, result, checking);
  }
  restoreFocus?.focus({ preventScroll: true });
}

function isCheckingLatency(subscriptionID) {
  const latency = state?.latency;
  return latency?.running && (!latency.subscriptionId || latency.subscriptionId === subscriptionID);
}

function renderPingButton(button, disabled, subscriptionID) {
  const latency = state?.latency;
  const busy = latency?.running
    ? (latency.subscriptionId || undefined) === subscriptionID
    : latencyRequestButton === button;
  button.disabled = disabled;
  button.setAttribute('aria-busy', String(busy));
}

function announceLatency() {
  const latency = state?.latency;
  if (latency?.running) {
    if (!latencyRunServerIDs) {
      latencyAnnouncement.textContent = latency.subscriptionId ? 'Checking server ping.' : 'Checking ping for all servers.';
    }
    latencyRunServerIDs = latency.subscriptionId
      ? cards.get(latency.subscriptionId)?.serverIDs ?? []
      : [...serverRows.keys()];
  } else if (latencyRunServerIDs) {
    const finished = latencyRunServerIDs.length
      && latencyRunServerIDs.every((id) => isLatencyComplete(latency?.results?.[id]));
    latencyAnnouncement.textContent = finished ? 'Server ping check complete.' : 'Server ping check stopped.';
    latencyRunServerIDs = null;
  }
}

function parseUnsigned(value) {
  if (typeof value !== 'string' || !/^\d{1,20}$/.test(value)) return null;
  const number = BigInt(value);
  return number <= 18_446_744_073_709_551_615n ? number : null;
}

function formatLocalDate(date) {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = String(date.getFullYear()).padStart(4, '0');
  return `${day}.${month}.${year}`;
}

function formatLastUpdated(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/.test(value)) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== value.slice(0, 19)) return '';
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `Last updated: ${formatLocalDate(date)} ${hour}:${minute}`;
}

function formatBytes(bytes) {
  const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB', 'EB'];
  let unitIndex = 0;
  let unitSize = 1n;
  while (bytes >= unitSize * 1000n) {
    unitSize *= 1000n;
    unitIndex++;
  }
  const tenths = (bytes * 10n + unitSize / 2n) / unitSize;
  const decimal = tenths % 10n;
  return `${tenths / 10n}${decimal ? `.${decimal}` : ''} ${units[unitIndex]}`;
}

function renderExpiry(card, now) {
  const timestamp = card.expiryDate?.getTime();
  if (timestamp === undefined) show(card.expiry, '');
  else if (timestamp === 0) show(card.expiry, 'No expiry');
  else show(card.expiry, `${timestamp > now ? 'Expires' : 'Expired'} ${formatLocalDate(card.expiryDate)}`);
}

function renderSubscriptionMetadata(card, subscription) {
  const interval = parseUnsigned(subscription.updateIntervalHours);
  const used = parseUnsigned(subscription.usedBytes);
  const total = parseUnsigned(subscription.totalBytes);
  const expiry = parseUnsigned(subscription.expiresAt);
  const expiryDate = expiry === null ? null : new Date(Number(expiry) * 1000);
  const traffic = used === null || total === null ? '' : `${formatBytes(used)} / ${total === 0n ? '∞' : formatBytes(total)}`;

  show(card.updated, formatLastUpdated(subscription.lastUpdatedAt));
  show(card.interval, interval === null ? '' : `Auto-refresh: ${interval} h`);
  show(card.traffic, traffic);
  card.expiryDate = Number.isFinite(expiryDate?.getTime()) ? expiryDate : null;
  renderExpiry(card, Date.now());
  show(card.description, typeof subscription.description === 'string' ? subscription.description : '');
}

function renderCards(subscriptions, canManage, canSelect, pingDisabled) {
  const ids = new Set(subscriptions.map(({ id }) => id));
  for (const [id, card] of cards) {
    if (ids.has(id)) continue;
    if (card.root.contains(document.activeElement)) subscriptionTrigger.focus({ preventScroll: true });
    for (const serverID of card.serverIDs) serverRows.delete(serverID);
    card.root.remove();
    cards.delete(id);
  }

  let nextCard = subscriptionList.firstElementChild;
  for (const subscription of subscriptions) {
    const card = cards.get(subscription.id) ?? makeCard(subscription.id);
    cards.set(subscription.id, card);
    if (card.root !== nextCard) subscriptionList.insertBefore(card.root, nextCard);
    nextCard = card.root.nextElementSibling;
    if (card.name.textContent !== subscription.name) card.name.textContent = subscription.name;
    card.name.title = subscription.name;
    renderSubscriptionMetadata(card, subscription);
    show(card.error, card.message);
    card.website.hidden = !subscription.hasWebsiteURL;
    card.support.hidden = !subscription.hasSupportURL;
    card.links.hidden = card.website.hidden && card.support.hidden;

    renderPingButton(card.ping, pingDisabled || !subscription.servers.length, card.id);
    card.refresh.disabled = !canManage || Boolean(subscriptionTask || state?.refreshingSubscriptionId);
    card.refresh.setAttribute('aria-busy', String(state?.refreshingSubscriptionId === card.id));
    card.more.disabled = !canManage || Boolean(subscriptionTask);
    card.copy.setAttribute('aria-disabled', String(Boolean(subscription.needsURL)));
    card.copy.title = subscription.needsURL ? 'Refresh with the original subscription link to enable copying.' : '';
    card.remove.disabled = card.more.disabled;
    if (card.more.disabled && card.menu.matches(':popover-open')) card.menu.hidePopover();
    renderServers(card, subscription.servers, canSelect, isCheckingLatency(card.id));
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
  importTarget = null;
  subscriptionForm.reset();
  errors.import = '';
}

function renderImport(canManage) {
  const open = importTarget !== null;
  const loading = open && subscriptionTask === 'import';
  const busy = Boolean(subscriptionTask || (importTarget && state?.refreshingSubscriptionId));
  const action = importTarget ? 'Refresh subscription' : 'Add subscription';
  const triggerLabel = open ? 'Close subscription form' : 'Add subscription';
  subscriptionTrigger.setAttribute('aria-label', triggerLabel);
  subscriptionTrigger.setAttribute('aria-expanded', String(open));
  subscriptionTrigger.title = triggerLabel;
  subscriptionTrigger.disabled = !canManage || Boolean(subscriptionTask);

  inlineImport.dataset.open = String(open);
  inlineImport.inert = !open;
  importTitle.textContent = action;
  subscriptionUrl.disabled = !open;
  subscriptionUrl.readOnly = busy;
  subscriptionUrl.setAttribute('aria-invalid', String(Boolean(errors.import)));
  subscriptionForm.setAttribute('aria-busy', String(loading));
  importButton.disabled = !canManage || !open || busy || !subscriptionUrl.value.trim();
  importButton.textContent = loading ? 'Loading subscription…' : action;
  show(importError, errors.import);
}

function render() {
  const status = state?.status ?? (errors.connection ? 'unavailable' : 'loading');
  const switching = status === 'stoppingForSwitch' || status === 'connectingForSwitch';
  const view = views[switching ? 'disconnecting' : status];
  const subscriptions = state?.subscriptions ?? [];
  const canEdit = status === 'disconnected' || status === 'error';
  const canManage = !workerUnavailable && (status === 'connected' || canEdit);
  const canSelect = canManage && (!connectionTask || connectionTask === 'select');

  if (app.dataset.status !== view.appearance) app.dataset.status = view.appearance;
  app.dataset.connectionStatus = status;
  if (statusAnnouncement.textContent !== view.title) statusAnnouncement.textContent = view.title;
  connectionButton.setAttribute('aria-label', view.action);
  if (switching) connectionButton.removeAttribute('title');
  else connectionButton.title = view.action;

  const powerDisabled = workerUnavailable || Boolean(connectionTask) ||
    !(status === 'connected' || status === 'connecting' || (canEdit && state?.selectedId));
  if (powerDisabled && document.activeElement === connectionButton) connection.focus({ preventScroll: true });
  connectionButton.disabled = powerDisabled;
  if (!powerDisabled && document.activeElement === connection) connectionButton.focus({ preventScroll: true });
  show(connectionError, errors.connection || state?.error || '');
  updateTimer();

  renderImport(canManage);
  const detail = workerUnavailable || status === 'unavailable' ? 'Subscriptions unavailable.'
    : status === 'loading' ? 'Loading subscriptions…'
      : !subscriptions.length ? 'No subscriptions yet.' : '';
  show(subscriptionEmpty, detail);
  show(serverError, errors.select || errors.latency);
  const pingDisabled = workerUnavailable || latencyRequestButton !== null || Boolean(state?.latency?.running);
  renderPingButton(checkAllLatencyButton, pingDisabled || !subscriptions.some((subscription) => subscription.servers.length));
  renderCards(subscriptions, canManage, canSelect, pingDisabled);
  announceLatency();
}

function errorMessage(error, fallback) {
  const message = error?.message?.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
  return message || fallback;
}

function showNextSubscriptionNotice() {
  const notice = subscriptionNotices.shift();
  if (!notice) {
    subscriptionNotice.replaceChildren();
    return;
  }
  const text = document.createElement('span');
  text.classList.toggle('subscription-notice-error', notice.error);
  text.textContent = notice.message;
  subscriptionNotice.replaceChildren(text);
  subscriptionNoticeTimer = window.setTimeout(() => {
    subscriptionNoticeTimer = undefined;
    showNextSubscriptionNotice();
  }, 2500);
}

function showSubscriptionNotice(message, error = false) {
  subscriptionNotices.push({ message, error });
  if (!subscriptionNoticeTimer) showNextSubscriptionNotice();
}

function showRefreshFailure({ subscriptionId, name, error }) {
  const label = name || findSubscription(subscriptionId)?.name || 'subscription';
  showSubscriptionNotice(`Could not refresh “${label}”.${error ? ` ${error}` : ''}`, true);
}

async function copySubscriptionURL(id) {
  let message = 'Subscription URL copied.';
  try {
    await vpnClient.copySubscriptionURL(id);
  } catch (error) {
    message = errorMessage(error, 'Could not copy the subscription URL.');
  }
  showSubscriptionNotice(message);
}

async function openSubscriptionLink(id, kind) {
  const card = cards.get(id);
  if (!card) return;
  card.message = '';
  show(card.error, card.message);
  try {
    await vpnClient.openSubscriptionLink(id, kind);
  } catch (error) {
    card.message = errorMessage(error, 'Could not open the subscription link.');
    show(card.error, card.message);
  }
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
  const row = serverRows.get(serverId);
  if (!row || !isCheckingLatency(row.card.id)) return;

  revision = update.revision;
  state.latency.results[serverId] = result;
  renderLatency(row.radio.parentElement, result, true);
}

async function runConnection(kind, action, fallback) {
  connectionTask = kind;
  errors[kind] = '';
  render();

  try {
    applySnapshot(await action());
  } catch (error) {
    errors[kind] = errorMessage(error, fallback);
  } finally {
    connectionTask = null;
    render();
  }
}

async function runSubscription(kind, action, reportError, onSuccess) {
  subscriptionTask = kind;
  render();

  try {
    const snapshot = await action();
    applySnapshot(snapshot);
    if (snapshot.subscriptionRefresh?.error) return false;
    onSuccess?.();
    return true;
  } catch (error) {
    reportError(error);
    return false;
  } finally {
    subscriptionTask = null;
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

function openImport(id) {
  closeImport();
  importTarget = id;
  render();
  subscriptionUrl.focus();
}

function dismissImport() {
  const trigger = cards.get(importTarget)?.refresh ?? subscriptionTrigger;
  closeImport();
  render();
  trigger.focus();
}

function findSubscription(id) {
  return state?.subscriptions?.find((subscription) => subscription.id === id);
}

function isActiveSubscription(id) {
  return state?.status === 'connected' &&
    findSubscription(id)?.servers.some(({ id: serverID }) => serverID === state.selectedId);
}

async function checkLatency(id) {
  const card = cards.get(id);
  const button = id === undefined ? checkAllLatencyButton : card?.ping;
  if (!button || button.disabled) return;

  latencyRequestButton = button;
  errors.latency = '';
  if (card) card.message = '';
  render();
  try {
    const snapshot = card ? await vpnClient.checkLatency(id) : await vpnClient.checkAllLatency();
    applySnapshot(snapshot);
  } catch (error) {
    const message = errorMessage(error, 'Could not check server ping.');
    if (card) card.message = message;
    else errors.latency = message;
  } finally {
    latencyRequestButton = null;
    render();
  }
}

async function refreshSubscription(id) {
  const card = cards.get(id);
  if (!card || card.refresh.disabled) return;
  card.message = '';
  if (findSubscription(id)?.needsURL) {
    openImport(id);
    return;
  }
  await runRefresh(id);
  if (document.activeElement === document.body) card.refresh.focus({ preventScroll: true });
}

function runRefresh(id, url, onSuccess) {
  const name = findSubscription(id)?.name;
  return runSubscription('refresh', () => vpnClient.refreshSubscription(id, url), (error) => {
    showRefreshFailure({ subscriptionId: id, name, error: errorMessage(error, '') });
  }, onSuccess);
}

function confirmRemoval(id) {
  const card = cards.get(id);
  if (!card || card.remove.disabled) return;
  const active = Boolean(isActiveSubscription(id));
  deleteTarget = { id, active };
  deleteDescription.textContent = active
    ? `Deleting “${card.name.textContent}” will disconnect the VPN.`
    : `Delete “${card.name.textContent}” and its servers?`;
  confirmDelete.textContent = active ? 'Disconnect VPN and delete' : 'Delete subscription';
  deleteDialog.returnValue = '';
  deleteDialog.showModal();
}

deleteDialog.addEventListener('close', async () => {
  const target = deleteTarget;
  deleteTarget = null;
  const card = cards.get(target?.id);
  if (!card) return;
  if (deleteDialog.returnValue !== 'delete') {
    card.more.focus({ preventScroll: true });
    return;
  }
  if (card.more.disabled) return;
  card.message = '';
  const deleted = await runSubscription('remove',
    () => vpnClient.removeSubscription(card.id, target.active), (error) => {
      card.message = errorMessage(error, 'Could not delete the subscription.');
    });
  if (deleted && importTarget === card.id) {
    closeImport();
    render();
  }
  if (document.activeElement === document.body || document.activeElement === card.more) {
    (deleted ? subscriptionTrigger : card.more).focus({ preventScroll: true });
  }
});

checkAllLatencyButton.addEventListener('click', () => void checkLatency());
subscriptionTrigger.addEventListener('click', () => {
  if (importTarget === null) openImport('');
  else dismissImport();
});
inlineImport.addEventListener('transitionend', (event) => {
  if (event.target === inlineImport && importTarget !== null && document.activeElement === subscriptionUrl) {
    subscriptionUrl.scrollIntoView({ block: 'nearest' });
  }
});
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.key !== 'Escape' || importTarget === null || subscriptionTrigger.disabled ||
      deleteDialog.open || document.querySelector('.subscription-menu:popover-open')) return;
  event.preventDefault();
  dismissImport();
});

subscriptionUrl.addEventListener('input', () => {
  errors.import = '';
  render();
});

subscriptionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (importTarget === null || importButton.disabled) return;
  const url = subscriptionUrl.value.trim();
  const validationError = subscriptionLinkError(url);
  if (validationError) {
    errors.import = validationError;
    render();
    subscriptionUrl.focus();
    return;
  }

  errors.import = '';
  const id = importTarget;
  const existing = new Set(cards.keys());
  const saved = id ? await runRefresh(id, url, closeImport) :
    await runSubscription('import', () => vpnClient.importSubscription(url), (error) => {
      errors.import = errorMessage(error, 'Could not load the subscription.');
    }, closeImport);
  if (document.activeElement !== document.body && !subscriptionForm.contains(document.activeElement)) return;
  if (saved) {
    const card = cards.get(id) ?? [...cards.values()].find((item) => !existing.has(item.id));
    (card?.name ?? subscriptionTrigger).focus();
  } else {
    subscriptionUrl.focus();
  }
});

subscriptionList.addEventListener('change', (event) => {
  const radio = event.target;
  if (connectionTask || radio.disabled) {
    render();
    return;
  }
  if (radio.value === state.selectedId) return;

  const selectServer = state.status === 'connected' ? vpnClient.switchServer : vpnClient.selectServer;
  void runConnection('select', () => selectServer(radio.value), 'Could not select the server.');
});

connectionButton.addEventListener('click', () => {
  if (connectionButton.disabled) return;

  if (state.status === 'connected' || state.status === 'connecting') {
    void runConnection('connection', () => vpnClient.disconnect(), 'Could not disconnect the VPN.');
  } else {
    void runConnection('connection', () => vpnClient.connect(), 'Could not connect the VPN.');
  }
});

async function initialize() {
  if (!vpnClient) {
    errors.connection = 'Open Most through the desktop app.';
    render();
    return;
  }

  const unsubscribe = vpnClient.onState((snapshot) => {
    if (snapshot.subscriptionRefresh?.error) showRefreshFailure(snapshot.subscriptionRefresh);
    if (snapshot.latencyUpdate) {
      applyLatencyUpdate(snapshot);
      return;
    }
    if (!applySnapshot(snapshot)) return;
    if (!snapshot.reply && !connectionTask) errors.connection = '';
    render();
  });
  const timer = window.setInterval(() => {
    updateTimer();
    const now = Date.now();
    for (const card of cards.values()) {
      if (card.expiryDate) renderExpiry(card, now);
    }
  }, 1000);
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

void initialize();
