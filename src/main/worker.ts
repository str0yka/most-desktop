import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type {
  LatencyUpdate, LinkKind, Snapshot, SubscriptionRefresh, VpnCommand, VpnEvent, VpnResponse, VpnState,
} from '../shared/vpn';

const workerError = 'The VPN process is unavailable. Check the build and restart Most.';

type WorkerMethod = VpnCommand | 'getSubscriptionURL' | 'getSubscriptionLink';

interface WorkerRequestOptions {
  readonly url?: string;
  readonly allowDisconnect?: boolean;
  readonly linkKind?: LinkKind;
}

export type WorkerResponse = VpnResponse & { readonly subscriptionURL?: string | undefined };

interface WorkerMessage {
  readonly id?: number;
  readonly state?: VpnState;
  readonly latencyUpdate?: LatencyUpdate;
  readonly error?: string;
  readonly subscriptionURL?: string;
  readonly subscriptionRefresh?: SubscriptionRefresh;
}

interface PendingRequest {
  readonly method: WorkerMethod;
  readonly value: string | undefined;
  readonly resolve: (response: WorkerResponse) => void;
}

export class Worker {
  private readonly child;
  private readonly ended: Promise<void>;
  private readonly pending = new Map<number, PendingRequest>();
  private requestId = 0;
  private revision = 0;
  private state: VpnState = { status: 'disconnected', subscriptions: [], selectedId: '' };
  private unavailable = false;
  private quitting = false;

  constructor(tunnelDirectory: string, profilePath: string, private readonly onState: (event: VpnEvent) => void) {
    this.child = spawn(join(tunnelDirectory, 'tunnel.exe'), [profilePath], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });

    this.ended = new Promise((resolve) => this.child.once('close', () => {
      if (this.quitting) this.finishPending();
      resolve();
    }));
    const fail = () => this.fail();
    this.child.on('error', fail);
    this.child.on('close', fail);
    this.child.stdin.on('error', fail);
    createInterface({ input: this.child.stdout }).on('line', (line) => this.receive(line));
  }

  private finishPending(): void {
    for (const { resolve } of this.pending.values()) resolve({ error: workerError });
    this.pending.clear();
  }

  private fail(): void {
    if (this.unavailable || this.quitting) return;
    this.unavailable = true;

    const { refreshingSubscriptionId, subscriptions } = this.state;
    const hasRefreshRequest = [...this.pending.values()].some(({ method, value }) =>
      method === 'refreshSubscription' && value === refreshingSubscriptionId);
    const subscriptionRefresh = refreshingSubscriptionId && !hasRefreshRequest ? {
      subscriptionId: refreshingSubscriptionId,
      name: subscriptions.find(({ id }) => id === refreshingSubscriptionId)?.name,
      error: workerError,
    } : undefined;
    this.finishPending();
    this.state = {
      ...this.state,
      status: 'error',
      connectedAt: undefined,
      error: workerError,
      refreshingSubscriptionId: undefined,
      latency: this.state.latency?.running ? undefined : this.state.latency,
    };
    this.onState({ revision: ++this.revision, state: this.state, workerUnavailable: true, subscriptionRefresh });
  }

  private receive(line: string): void {
    if (this.unavailable) return;
    let message: WorkerMessage | null;
    try {
      message = JSON.parse(line) as WorkerMessage | null;
    } catch {
      this.fail();
      return;
    }
    if (message === null) {
      this.fail();
      return;
    }

    const id = message.id ?? 0;
    const pending = this.pending.get(id);
    if (pending?.method === 'getSubscriptionURL' || pending?.method === 'getSubscriptionLink') {
      this.pending.delete(id);
      pending.resolve({ subscriptionURL: message.subscriptionURL, error: message.error });
      return;
    }

    let snapshot: Snapshot | undefined;
    if (message.state) {
      this.state = message.state;
      snapshot = {
        revision: ++this.revision,
        state: this.state,
        reply: Boolean(id),
        ...(message.subscriptionRefresh ? { subscriptionRefresh: message.subscriptionRefresh } : {}),
      };
      this.onState(snapshot);
    } else if (message.latencyUpdate) {
      this.onState({ revision: ++this.revision, latencyUpdate: message.latencyUpdate });
    }
    if (pending) {
      pending.resolve({ snapshot, error: message.error });
      this.pending.delete(id);
    }
  }

  request(method: WorkerMethod, value?: string, options?: WorkerRequestOptions): Promise<WorkerResponse> {
    if (this.unavailable || this.quitting) return Promise.resolve({ error: workerError });
    const id = ++this.requestId;
    return new Promise((resolve) => {
      this.pending.set(id, { method, value, resolve });
      this.child.stdin.write(`${JSON.stringify({ id, method, value, ...options })}\n`);
    });
  }

  async shutdown(): Promise<void> {
    if (this.quitting) return this.ended;
    this.quitting = true;
    this.child.stdin.end();
    const timeout = setTimeout(() => this.child.kill(), 15_000);
    try {
      await this.ended;
    } finally {
      clearTimeout(timeout);
    }
  }
}
