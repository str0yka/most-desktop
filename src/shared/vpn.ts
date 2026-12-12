export type VpnStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'disconnecting'
  | 'stoppingForSwitch'
  | 'connectingForSwitch'
  | 'error';

export type LinkKind = 'website' | 'support';

export interface Server {
  readonly id: string;
  readonly name: string;
  readonly protocol?: string;
  readonly transport?: string;
  readonly security?: string;
}

export interface Subscription {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly lastUpdatedAt?: string;
  readonly updateIntervalHours?: string;
  readonly usedBytes?: string;
  readonly totalBytes?: string;
  readonly expiresAt?: string;
  readonly hasWebsiteURL?: boolean;
  readonly hasSupportURL?: boolean;
  readonly needsURL?: boolean;
  readonly servers: readonly Server[];
}

export type LatencyResult =
  | { readonly status: 'success'; readonly milliseconds: number }
  | { readonly status: 'checking' | 'unavailable'; readonly milliseconds?: number };

export interface LatencySnapshot {
  readonly running: boolean;
  readonly subscriptionId?: string | undefined;
  readonly results: Readonly<Partial<Record<string, LatencyResult>>>;
}

export interface LatencyUpdate {
  readonly serverId: string;
  readonly result: LatencyResult;
}

export interface SubscriptionRefresh {
  readonly subscriptionId: string;
  readonly name?: string | undefined;
  readonly error?: string;
}

export interface VpnState {
  readonly status: VpnStatus;
  readonly subscriptions: readonly Subscription[];
  readonly selectedId: string;
  readonly connectedAt?: string | undefined;
  readonly error?: string;
  readonly latency?: LatencySnapshot | undefined;
  readonly refreshingSubscriptionId?: string | undefined;
}

export interface Snapshot {
  readonly revision: number;
  readonly state: VpnState;
  readonly reply?: boolean;
  readonly workerUnavailable?: boolean;
  readonly subscriptionRefresh?: SubscriptionRefresh | undefined;
}

export interface LatencyEvent {
  readonly revision: number;
  readonly latencyUpdate: LatencyUpdate;
}

export type VpnEvent = Snapshot | LatencyEvent;

export interface VpnResponse {
  readonly snapshot?: Snapshot | undefined;
  readonly error?: string | undefined;
}

export interface VpnClient {
  readonly getState: () => Promise<Snapshot>;
  readonly importSubscription: (url: string) => Promise<Snapshot>;
  readonly refreshSubscription: (id: string, url?: string) => Promise<Snapshot>;
  readonly removeSubscription: (id: string, allowDisconnect?: boolean) => Promise<Snapshot>;
  readonly copySubscriptionURL: (id: string) => Promise<void>;
  readonly openSubscriptionLink: (id: string, kind: LinkKind) => Promise<void>;
  readonly selectServer: (id: string) => Promise<Snapshot>;
  readonly switchServer: (id: string) => Promise<Snapshot>;
  readonly connect: () => Promise<Snapshot>;
  readonly disconnect: () => Promise<Snapshot>;
  readonly checkLatency: (id: string) => Promise<Snapshot>;
  readonly checkAllLatency: () => Promise<Snapshot>;
  readonly onState: (callback: (event: VpnEvent) => void) => () => void;
}

export type VpnCommand = Exclude<keyof VpnClient, 'onState'>;
