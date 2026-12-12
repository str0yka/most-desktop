import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type {
  CommandReply, LatencyEvent, LinkKind, RefreshResult, Snapshot, VpnClient, VpnEvent, VpnState,
} from '../shared/vpn';

const workerError = 'The VPN process is unavailable. Check the build and restart Most.';
type Method = Exclude<keyof VpnClient, 'onState' | 'copySubscriptionURL' | 'openSubscriptionLink'>
  | 'getSubscriptionURL' | 'getSubscriptionLink';

interface Message {
  id?: number;
  state?: VpnState;
  latencyUpdate?: LatencyEvent['latencyUpdate'];
  error?: string;
  subscriptionURL?: string;
  subscriptionRefresh?: RefreshResult;
}

interface WorkerReply extends CommandReply {
  subscriptionURL?: string;
}

interface Pending {
  detached?: boolean;
  method: Method;
  value?: string;
  resolve(reply: WorkerReply): void;
}

export class Worker {
  private readonly child;
  private readonly ended: Promise<void>;
  private readonly pending = new Map<number, Pending>();
  private requestId = 0;
  private revision = 0;
  private state: VpnState = { status: 'disconnected', subscriptions: [], selectedId: '' };
  private unavailable = false;
  private closing = false;

  constructor(executable: string, profiles: string, private readonly publish: (event: VpnEvent) => void) {
    this.child = spawn(executable, [profiles], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.ended = new Promise(resolve => this.child.once('close', () => resolve()));
    this.child.on('error', this.fail);
    this.child.on('close', this.fail);
    this.child.stdin.on('error', this.fail);
    createInterface({ input: this.child.stdout }).on('line', line => {
      if (this.unavailable) return;
      let message: Message;
      try {
        message = JSON.parse(line);
      } catch {
        this.fail();
        return;
      }
      if (!message || typeof message !== 'object') return this.fail();
      this.receive(message);
    });
  }

  detachRenderer() {
    // The old page's pending promises can no longer display an error.
    for (const request of this.pending.values()) request.detached = true;
  }

  private fail = () => {
    if (this.unavailable) return;
    this.unavailable = true;
    const { refreshingSubscriptionId, subscriptions } = this.state;
    const hasRefreshRequest = [...this.pending.values()].some(({ method, value, detached }) =>
      !detached && method === 'refreshSubscription' && value === refreshingSubscriptionId);
    for (const { resolve } of this.pending.values()) resolve({ error: workerError });
    this.pending.clear();
    if (this.closing) return;

    this.state = {
      ...this.state,
      status: 'error',
      connectedAt: undefined,
      error: workerError,
      refreshingSubscriptionId: undefined,
      latency: this.state.latency?.running ? undefined : this.state.latency,
    };
    const terminal: Snapshot = { revision: ++this.revision, state: this.state, workerUnavailable: true };
    // A pending manual refresh reports the failure through its rejected request.
    if (refreshingSubscriptionId && !hasRefreshRequest) {
      terminal.subscriptionRefresh = {
        subscriptionId: refreshingSubscriptionId,
        name: subscriptions.find(({ id }) => id === refreshingSubscriptionId)?.name,
        error: workerError,
      };
    }
    this.publish(terminal);
  };

  private receive(message: Message) {
    const { id, state, latencyUpdate, subscriptionRefresh, error } = message;
    const pending = id ? this.pending.get(id) : undefined;
    if (id) this.pending.delete(id);
    if (pending?.method === 'getSubscriptionURL' || pending?.method === 'getSubscriptionLink') {
      pending.resolve({ subscriptionURL: message.subscriptionURL, error });
      return;
    }
    let snapshot: Snapshot | undefined;
    if (state) {
      this.state = state;
      snapshot = { revision: ++this.revision, state, reply: Boolean(id) };
      if (subscriptionRefresh) snapshot.subscriptionRefresh = subscriptionRefresh;
      this.publish(snapshot);
    } else if (latencyUpdate) {
      this.publish({ revision: ++this.revision, latencyUpdate });
    }
    pending?.resolve({ snapshot, error });
  }

  request(method: Method, value?: string, options?: { url?: string; linkKind?: LinkKind; allowDisconnect?: boolean }): Promise<WorkerReply> {
    if (this.unavailable || this.closing) return Promise.resolve({ error: workerError });
    const id = ++this.requestId;
    return new Promise(resolve => {
      this.pending.set(id, { method, value, resolve });
      this.child.stdin.write(JSON.stringify({ id, method, value, ...options }) + '\n');
    });
  }

  async shutdown() {
    this.closing = true;
    this.child.stdin.end();
    const timeout = setTimeout(() => this.child.kill(), 15_000);
    try {
      await this.ended;
    } finally {
      clearTimeout(timeout);
    }
  }
}
