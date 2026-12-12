export type Status = 'disconnected' | 'connecting' | 'connected' | 'disconnecting'
  | 'stoppingForSwitch' | 'connectingForSwitch' | 'error';
export type LinkKind = 'website' | 'support';

export interface Server {
  id: string;
  name: string;
  protocol: string;
  transport: string;
  security: string;
}

export interface Subscription {
  id: string;
  name: string;
  description?: string;
  lastUpdatedAt?: string;
  updateIntervalHours?: string;
  usedBytes?: string;
  totalBytes?: string;
  expiresAt?: string;
  hasWebsiteURL: boolean;
  hasSupportURL: boolean;
  needsURL?: boolean;
  servers: Server[];
}

export type LatencyResult =
  | { status: 'checking' | 'unavailable'; milliseconds?: number }
  | { status: 'success'; milliseconds: number };

export interface Latency {
  running: boolean;
  subscriptionId?: string;
  results: Record<string, LatencyResult>;
}

export interface VpnState {
  status: Status;
  subscriptions: Subscription[];
  selectedId: string;
  connectedAt?: string;
  error?: string;
  latency?: Latency;
  refreshingSubscriptionId?: string;
}

export interface RefreshResult {
  subscriptionId: string;
  name?: string;
  error?: string;
}

export interface Snapshot {
  revision: number;
  state: VpnState;
  workerUnavailable?: boolean;
  reply?: boolean;
  subscriptionRefresh?: RefreshResult;
}

export interface LatencyEvent {
  revision: number;
  latencyUpdate: { serverId: string; result: LatencyResult };
}

export type VpnEvent = Snapshot | LatencyEvent;
export interface CommandReply {
  snapshot?: Snapshot;
  error?: string;
}

export interface VpnClient {
  getState(): Promise<Snapshot>;
  importSubscription(url: string): Promise<Snapshot>;
  refreshSubscription(id: string, url?: string): Promise<Snapshot>;
  removeSubscription(id: string, allowDisconnect: boolean): Promise<Snapshot>;
  copySubscriptionURL(id: string): Promise<void>;
  openSubscriptionLink(id: string, kind: LinkKind): Promise<void>;
  selectServer(id: string): Promise<Snapshot>;
  switchServer(id: string): Promise<Snapshot>;
  connect(): Promise<Snapshot>;
  disconnect(): Promise<Snapshot>;
  checkLatency(id: string): Promise<Snapshot>;
  checkAllLatency(): Promise<Snapshot>;
  onState(callback: (event: VpnEvent) => void): () => void;
}
