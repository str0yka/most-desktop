import { memo, useEffect, useState } from 'react';
import type { LinkKind, Subscription } from '../shared/vpn';
import { formatBytes, formatLastUpdated, formatLocalDate, parseUnsigned } from './format';

function Expiry({ value }: { value?: string }) {
  const seconds = parseUnsigned(value);
  const date = new Date(seconds === null ? NaN : Number(seconds) * 1000);
  const [now, setNow] = useState(Date.now);
  const timestamp = date.getTime();
  useEffect(() => {
    setNow(Date.now());
    if (!timestamp || timestamp <= Date.now()) return;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= timestamp) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [timestamp]);
  const text = !Number.isFinite(timestamp) ? '' : timestamp === 0 ? 'No expiry'
    : `${timestamp > now ? 'Expires' : 'Expired'} ${formatLocalDate(date)}`;
  return <div className="subscription-expiry" hidden={!text}>{text}</div>;
}

export const Metadata = memo(function Metadata({ item }: { item: Subscription }) {
  const interval = parseUnsigned(item.updateIntervalHours);
  const used = parseUnsigned(item.usedBytes);
  const total = parseUnsigned(item.totalBytes);
  const updated = formatLastUpdated(item.lastUpdatedAt);
  const traffic = used === null || total === null ? '' :
    `${formatBytes(used)} / ${total === 0n ? '∞' : formatBytes(total)}`;
  return (
    <>
      <div className="subscription-metadata">
        <div className="subscription-updated" hidden={!updated}>{updated}</div>
        <div className="subscription-interval" hidden={interval === null}>
          {interval !== null && `Auto-refresh: ${interval} h`}
        </div>
        <div className="subscription-traffic" hidden={!traffic}>{traffic}</div>
        <Expiry value={item.expiresAt} />
      </div>
      <p className="subscription-description" hidden={!item.description}>{item.description}</p>
    </>
  );
});

export function Links({ item, unavailable, open }: {
  item: Subscription; unavailable: boolean; open(kind: LinkKind): void;
}) {
  return (
    <div className="subscription-links" hidden={!item.hasWebsiteURL && !item.hasSupportURL}>
      <button className="subscription-website" type="button" hidden={!item.hasWebsiteURL}
        disabled={unavailable} onClick={() => open('website')}>Website</button>
      <button className="subscription-support" type="button" hidden={!item.hasSupportURL}
        disabled={unavailable} onClick={() => open('support')}>Support</button>
    </div>
  );
}
