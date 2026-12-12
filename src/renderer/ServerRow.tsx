import { memo, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { LatencyResult, Server } from '../shared/vpn';
import { ServerIcon } from './icons';
import { regionNames, serverLocation, serverProtocol } from './location';

function latencyLabel(result: LatencyResult | undefined, running: boolean) {
  if (result?.status === 'success') {
    const ms = result.milliseconds;
    const kind = ms < 250 ? 'fast' : ms < 1000 ? 'medium' : 'slow';
    return { kind, text: ms + 'ms', description: `Latency ${ms} ms (${kind}).` };
  }
  if (result?.status === 'unavailable') {
    return { kind: 'unavailable', text: 'n/a', description: 'Latency unavailable.' };
  }
  if (result?.status === 'checking') {
    return { kind: 'checking', text: running ? '…' : '', description: 'Checking latency.' };
  }
  return running ? { kind: 'queued', text: '…', description: 'Waiting to check latency.' }
    : { kind: 'idle', text: '', description: '' };
}

function Flag({ country, name }: { country?: string; name: string }) {
  const [loaded, setLoaded] = useState('');
  useLayoutEffect(() => {
    if (!country) return;
    const flag = new Image();
    flag.onload = () => setLoaded(country);
    flag.src = 'flags/' + country.toLowerCase() + '.svg';
    return () => { flag.onload = null; };
  }, [country]);
  if (!country || loaded !== country) {
    return <span className="server-flag server-icon" aria-hidden="true"><ServerIcon /></span>;
  }
  const label = regionNames.of(country);
  return <img className="server-flag" alt={label === name ? '' : label || ''}
    src={'flags/' + country.toLowerCase() + '.svg'} />;
}

interface Props {
  server: Server;
  index: number;
  selected: boolean;
  disabled: boolean;
  result?: LatencyResult;
  checking: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  select(id: string): void;
}

export const ServerRow = memo(function ServerRow({
  server, index, selected, disabled, result, checking, heading, select,
}: Props) {
  const detail = useId();
  const input = useRef<HTMLInputElement>(null);
  const location = serverLocation(server.name?.trim() || '');
  const name = location.name || 'Server ' + (index + 1);
  const protocol = serverProtocol(server);
  const { kind, text, description } = latencyLabel(result, checking);

  useLayoutEffect(() => {
    const radio = input.current;
    return () => {
      if (radio === document.activeElement) heading.current?.focus({ preventScroll: true });
    };
  }, [heading]);

  return (
    <li>
      <label className="next-server">
        <input ref={input} type="radio" name="vpn-server" value={server.id} checked={selected}
          disabled={disabled} aria-describedby={detail} onChange={() => select(server.id)} />
        <Flag {...location} />
        <span className="next-location">
          <span className="next-country" title={name}>{name}</span>
          <span className="next-city" title={protocol} hidden={!protocol}>{protocol}</span>
        </span>
        <span className="next-latency" data-status={kind} aria-hidden="true">
          <span className="latency-value">{text}</span>
          <span className="latency-strips"><span /><span /><span /></span>
        </span>
        <span className="latency-description" id={detail} hidden>{description}</span>
      </label>
    </li>
  );
});
