import { memo, useId, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { LatencyResult, Server, Subscription } from '../../shared/vpn';
import { canManage } from '../store';
import type { Store, View } from '../store';

const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
const regionNames = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
const emoji = /\p{RGI_Emoji}|\p{Emoji_Presentation}|[0-9#*]\u20e3/v;
const regionalFlag = /^\p{RGI_Emoji_Flag_Sequence}$/v;
const latencyDescriptions = {
  idle: '',
  queued: 'Waiting to check latency.',
  checking: 'Checking latency.',
};

function serverLocation(name: string) {
  for (const { segment, index } of graphemes.segment(name)) {
    if (!emoji.test(segment) || segment.includes('\uFE0E')) continue;
    if (!regionalFlag.test(segment)) break;
    const country = Array.from(segment, (letter) =>
      String.fromCharCode(letter.codePointAt(0)! - 0x1F1E6 + 65)).join('');
    return { name: (name.slice(0, index) + name.slice(index + segment.length)).trim(), country };
  }
  return { name };
}

function serverProtocol({ protocol, transport, security }: Server) {
  const network = transport?.trim().toUpperCase();
  return [protocol?.trim().toUpperCase(), network === 'RAW' ? 'TCP' : network, security?.trim().toUpperCase()]
    .filter(Boolean).join(' / ');
}

function latencyDisplay(result: LatencyResult | undefined, running: boolean) {
  if (result?.status === 'success') {
    const { milliseconds } = result;
    const status = milliseconds < 250 ? 'fast' : milliseconds < 1000 ? 'medium' : 'slow';
    return { status, value: `${milliseconds}ms`, description: `Latency ${milliseconds} ms (${status}).` };
  }
  if (result?.status === 'unavailable') {
    return { status: 'unavailable', value: 'n/a', description: 'Latency unavailable.' };
  }
  const status = result?.status ?? (running ? 'queued' : 'idle');
  return { status, value: running ? '…' : '', description: latencyDescriptions[status] };
}

function ServerIcon() {
  return (
    <span className="server-flag server-icon" aria-hidden="true">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" focusable="false">
        <rect x="3" y="4" width="18" height="7" rx="2" />
        <rect x="3" y="13" width="18" height="7" rx="2" />
        <path d="M7 7.5h.01M7 16.5h.01" />
      </svg>
    </span>
  );
}

function ServerFlag({ country, name }: { country: string; name: string }) {
  const [loaded, setLoaded] = useState(false);
  const countryName = regionNames.of(country);
  return (
    <>
      {!loaded && <ServerIcon />}
      <img className={loaded ? 'server-flag' : undefined} hidden={!loaded}
        src={`flags/${country.toLowerCase()}.svg`} alt={countryName === name ? '' : countryName ?? ''}
        onLoad={() => setLoaded(true)} onError={() => setLoaded(false)} />
    </>
  );
}

interface ServerRowProps {
  server: Server;
  index: number;
  selected: boolean;
  canSelect: boolean;
  result?: LatencyResult;
  checking: boolean;
  select: Store['select'];
  heading: RefObject<HTMLHeadingElement | null>;
}

const ServerRow = memo(function ServerRow({ server, index, selected, canSelect, result, checking, select, heading }: ServerRowProps) {
  const detailId = useId();
  const radioRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    const radio = radioRef.current;
    return () => {
      if (!radio || radio.ownerDocument.activeElement !== radio) return;
      const title = heading.current;
      // Once the commit finishes, both the row removal and any parent focus change are visible.
      queueMicrotask(() => {
        if (!radio.isConnected && title?.isConnected && radio.ownerDocument.activeElement === radio.ownerDocument.body) {
          title.focus({ preventScroll: true });
        }
      });
    };
  }, [heading]);

  const location = serverLocation(server.name?.trim() || '');
  const name = location.name || `Server ${index + 1}`;
  const protocol = serverProtocol(server);
  const latency = latencyDisplay(result, checking);

  return (
    <li>
      <label className="next-server">
        <input ref={radioRef} type="radio" name="vpn-server" value={server.id} checked={selected}
          disabled={!canSelect} aria-describedby={detailId} onChange={() => void select(server.id)} />
        {location.country
          ? <ServerFlag key={location.country} country={location.country} name={location.name} />
          : <ServerIcon />}
        <span className="next-location">
          <span className="next-country" title={name}>{name}</span>
          <span className="next-city" title={protocol} hidden={!protocol}>{protocol}</span>
        </span>
        <span className="next-latency" data-status={latency.status} aria-hidden="true">
          <span className="latency-value">{latency.value}</span>
          <span className="latency-strips"><span /><span /><span /></span>
        </span>
        <span id={detailId} className="latency-description" hidden>{latency.description}</span>
      </label>
    </li>
  );
});

interface ServerListProps {
  item: Subscription;
  view: View;
  store: Store;
  heading: RefObject<HTMLHeadingElement | null>;
}

export function ServerList({ item, view, store, heading }: ServerListProps) {
  const latency = view.state?.latency;
  const checking = Boolean(latency?.running && (!latency.subscriptionId || latency.subscriptionId === item.id));
  const canSelect = canManage(view) && (!view.connectionTask || view.connectionTask === 'select');
  return (
    <ul className="next-server-list" role="list">
      {item.servers.map((server, index) => (
        <ServerRow key={server.id} server={server} index={index} selected={server.id === view.state?.selectedId}
          canSelect={canSelect} result={latency?.results[server.id]} checking={checking} select={store.select} heading={heading} />
      ))}
    </ul>
  );
}
