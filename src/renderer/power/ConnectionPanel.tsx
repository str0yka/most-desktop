import { useLayoutEffect, useRef, useState } from 'react';
import type { VpnState } from '../../shared/vpn';
import { mountAsciiField } from './ascii-field';

const views = {
  loading: { title: 'Checking VPN status…', action: 'Connect VPN', appearance: 'off' },
  disconnected: { title: 'Disconnected', action: 'Connect VPN', appearance: 'off' },
  connecting: { title: 'Connecting…', action: 'Cancel connection', appearance: 'connecting' },
  connected: { title: 'Connected', action: 'Disconnect VPN', appearance: 'on' },
  disconnecting: { title: 'Disconnecting…', action: 'Disconnecting…', appearance: 'disconnecting' },
  error: { title: 'VPN error', action: 'Connect VPN', appearance: 'off' },
  unavailable: { title: 'VPN status unavailable', action: 'Connect VPN', appearance: 'off' },
};

export function connectionView(state: VpnState, loaded: boolean, error: string) {
  const status = loaded ? state.status : error ? 'unavailable' : 'loading';
  const switching = status === 'stoppingForSwitch' || status === 'connectingForSwitch';
  return { status, switching, ...views[switching ? 'disconnecting' : status] };
}

interface Props {
  state: VpnState;
  loaded: boolean;
  busy: boolean;
  unavailable: boolean;
  error: string;
  onPower: () => void;
}

function Elapsed({ connected, connectedAt }: { connected: boolean; connectedAt?: string }) {
  const started = connected && connectedAt ? Date.parse(connectedAt) : NaN;
  const [seconds, setSeconds] = useState(0);

  useLayoutEffect(() => {
    if (!Number.isFinite(started)) return;
    const update = () => setSeconds(Math.max(0, Math.floor((Date.now() - started) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [started]);

  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return (
    <time id="elapsed" className="next-power-time" hidden={connected && !Number.isFinite(started)}
      dateTime={seconds ? `PT${seconds}S` : undefined}>
      {parts.map((part) => String(part).padStart(2, '0')).join(':')}
    </time>
  );
}

function AsciiField({ connected }: { connected: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const field = useRef<ReturnType<typeof mountAsciiField>>(null);

  useLayoutEffect(() => {
    field.current = mountAsciiField(canvas.current!);
    return () => {
      field.current?.dispose();
      field.current = null;
    };
  }, []);
  useLayoutEffect(() => field.current?.refresh(), [connected]);

  return <canvas ref={canvas} className="next-ascii" aria-hidden="true" />;
}

export function ConnectionPanel({ state, loaded, error, busy, unavailable, onPower }: Props) {
  const panel = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const view = connectionView(state, loaded, error);
  const { status, switching, title, action } = view;
  const canEdit = status === 'disconnected' || status === 'error';
  const disabled = unavailable || busy ||
    !(status === 'connected' || status === 'connecting' || (canEdit && state.selectedId));
  const message = error || state.error || '';

  useLayoutEffect(() => {
    // Transfer focus before Chromium drops it on disabling a focused button.
    const power = button.current!;
    const section = panel.current!;
    if (disabled && document.activeElement === power) section.focus({ preventScroll: true });
    power.disabled = disabled;
    if (!disabled && document.activeElement === section) power.focus({ preventScroll: true });
  }, [disabled]);

  return (
    <section ref={panel} id="connection" className="next-connection" aria-label="VPN connection" tabIndex={-1}>
      <AsciiField connected={status === 'connected'} />
      <button ref={button} id="connection-button" className="next-power" type="button" aria-label={action}
        title={switching ? undefined : action} onClick={onPower}>
        <span className="next-power-face" aria-hidden="true">
          <span className="next-power-symbol">
            <span className="next-power-glyph next-power-glyph-toggle">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                <path d="M12 2v10m5.65-7.65a8 8 0 1 1-11.3 0" />
              </svg>
            </span>
            <span className="next-power-glyph next-power-glyph-cancel">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </span>
          </span>
          <Elapsed connected={status === 'connected'} connectedAt={state.connectedAt} />
        </span>
      </button>
      <span id="connection-status" className="next-status-announcement" role="status">{title}</span>
      <p id="connection-error" className="app-error connection-error" role="alert" hidden={!message}>{message}</p>
    </section>
  );
}
