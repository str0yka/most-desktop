import { useLayoutEffect, useRef, useState } from 'react';
import { Ascii } from './animation/Ascii';
import { canPower, type Store, type View } from './store';

const views = {
  loading: { title: 'Checking VPN status…', action: 'Connect VPN', appearance: 'off' },
  disconnected: { title: 'Disconnected', action: 'Connect VPN', appearance: 'off' },
  connecting: { title: 'Connecting…', action: 'Cancel connection', appearance: 'connecting' },
  connected: { title: 'Connected', action: 'Disconnect VPN', appearance: 'on' },
  disconnecting: { title: 'Disconnecting…', action: 'Disconnecting…', appearance: 'disconnecting' },
  error: { title: 'VPN error', action: 'Connect VPN', appearance: 'off' },
  unavailable: { title: 'VPN status unavailable', action: 'Connect VPN', appearance: 'off' },
};

export function connectionView(view: View) {
  const status = view.state?.status ?? (view.connectionError ? 'unavailable' : 'loading');
  const switching = status === 'stoppingForSwitch' || status === 'connectingForSwitch';
  return { status, switching, ...views[switching ? 'disconnecting' : status] };
}

function Elapsed({ connected, connectedAt }: { connected: boolean; connectedAt?: string }) {
  const started = connected ? Date.parse(connectedAt ?? '') : NaN;
  const [now, setNow] = useState(Date.now);
  useLayoutEffect(() => {
    if (!Number.isFinite(started)) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [started]);
  const seconds = Number.isFinite(started) ? Math.max(0, Math.floor((now - started) / 1000)) : 0;
  const text = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
  return <time id="elapsed" className="next-power-time" hidden={connected && Number.isNaN(started)}
    dateTime={`PT${seconds}S`}>{text}</time>;
}

export function Connection({ store, view }: { store: Store; view: View }) {
  const panel = useRef<HTMLElement>(null);
  const power = useRef<HTMLButtonElement>(null);
  const enabled = canPower(view);
  const { status, switching, action, title } = connectionView(view);
  const error = view.connectionError || view.state?.error;
  const connected = status === 'connected';

  useLayoutEffect(() => {
    const button = power.current!;
    const section = panel.current!;
    if (!enabled && document.activeElement === button) section.focus({ preventScroll: true });
    button.disabled = !enabled;
    if (enabled && document.activeElement === section) button.focus({ preventScroll: true });
  }, [enabled]);

  return (
    <section ref={panel} id="connection" className="next-connection" aria-label="VPN connection" tabIndex={-1}>
      <Ascii connected={connected} />
      <button ref={power} id="connection-button" className="next-power" type="button"
        aria-label={action} title={switching ? undefined : action} onClick={() => void store.power()}>
        <span className="next-power-face" aria-hidden="true">
          <span className="next-power-symbol">
            <span className="next-power-glyph next-power-glyph-toggle">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                <path d="M12 2v10m5.65-7.65a8 8 0 1 1-11.3 0"/>
              </svg>
            </span>
            <span className="next-power-glyph next-power-glyph-cancel">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                <path d="m6 6 12 12M18 6 6 18"/>
              </svg>
            </span>
          </span>
          <Elapsed connected={connected} connectedAt={view.state?.connectedAt} />
        </span>
      </button>
      <span id="connection-status" className="next-status-announcement" role="status">{title}</span>
      <p id="connection-error" className="app-error connection-error" role="alert" hidden={!error}>{error}</p>
    </section>
  );
}
