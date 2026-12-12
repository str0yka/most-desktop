import { useEffect, useState } from 'react';
import type { Subscription } from '../../shared/vpn';

function parseUnsigned(value: string | undefined) {
  if (typeof value !== 'string' || !/^\d{1,20}$/.test(value)) return null;
  const number = BigInt(value);
  return number <= 18_446_744_073_709_551_615n ? number : null;
}

function formatLocalDate(date: Date) {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = String(date.getFullYear()).padStart(4, '0');
  return `${day}.${month}.${year}`;
}

function formatLastUpdated(value: string | undefined) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/.test(value)) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== value.slice(0, 19)) return '';
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `Last updated: ${formatLocalDate(date)} ${hour}:${minute}`;
}

function formatBytes(bytes: bigint) {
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

function formatExpiry(timestamp: number | null) {
  if (timestamp === null) return '';
  if (timestamp === 0) return 'No expiry';
  return `${timestamp > Date.now() ? 'Expires' : 'Expired'} ${formatLocalDate(new Date(timestamp))}`;
}

function Expiry({ timestamp }: { timestamp: number | null }) {
  const [text, setText] = useState(() => formatExpiry(timestamp));
  useEffect(() => {
    if (!timestamp) return;
    const timer = window.setInterval(() => setText(formatExpiry(timestamp)), 1000);
    return () => window.clearInterval(timer);
  }, [timestamp]);
  return <div className="subscription-expiry" hidden={!text}>{text}</div>;
}

export function Metadata({ item }: { item: Subscription }) {
  const intervalHours = parseUnsigned(item.updateIntervalHours);
  const used = parseUnsigned(item.usedBytes);
  const total = parseUnsigned(item.totalBytes);
  const expiry = parseUnsigned(item.expiresAt);
  const expiryTime = expiry === null ? NaN : new Date(Number(expiry) * 1000).getTime();
  const timestamp = Number.isFinite(expiryTime) ? expiryTime : null;

  const updated = formatLastUpdated(item.lastUpdatedAt);
  const interval = intervalHours === null ? '' : `Auto-refresh: ${intervalHours} h`;
  const traffic = used === null || total === null ? '' : `${formatBytes(used)} / ${total === 0n ? '∞' : formatBytes(total)}`;
  const description = typeof item.description === 'string' ? item.description : '';

  return (
    <>
      <div className="subscription-metadata">
        <div className="subscription-updated" hidden={!updated}>{updated}</div>
        <div className="subscription-interval" hidden={!interval}>{interval}</div>
        <div className="subscription-traffic" hidden={!traffic}>{traffic}</div>
        <Expiry key={timestamp ?? 'none'} timestamp={timestamp} />
      </div>
      <p className="subscription-description" hidden={!description}>{description}</p>
    </>
  );
}
