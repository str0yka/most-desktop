import { clipboard, shell } from 'electron';
import type { CommandReply, LinkKind, VpnClient } from '../shared/vpn';
import type { Worker } from './worker';

async function copySubscriptionURL(worker: Worker, id: string): Promise<CommandReply> {
  const { subscriptionURL, error } = await worker.request('getSubscriptionURL', id);
  if (error) return { error };
  if (typeof subscriptionURL !== 'string' || !subscriptionURL) {
    return { error: 'The subscription URL is unavailable.' };
  }
  try {
    await clipboard.writeText(subscriptionURL);
    return {};
  } catch {
    return { error: 'Could not copy the subscription URL.' };
  }
}

async function openSubscriptionLink(worker: Worker, id: string, kind: LinkKind): Promise<CommandReply> {
  const { subscriptionURL, error } = await worker.request('getSubscriptionLink', id, { linkKind: kind });
  if (error) return { error };
  const address = typeof subscriptionURL === 'string' ? URL.parse(subscriptionURL) : null;
  if (!address?.hostname || !subscriptionURL || !/^https?:\/\//i.test(subscriptionURL) || address.username || address.password) {
    return { error: 'The subscription link is unavailable.' };
  }
  try {
    await shell.openExternal(address.href);
    return {};
  } catch {
    return { error: 'Could not open the subscription link.' };
  }
}

type Command = Exclude<keyof VpnClient, 'onState'>;
const needsValue: Record<Command, boolean> = {
  getState: false, connect: false, disconnect: false, checkAllLatency: false,
  importSubscription: true, refreshSubscription: true, removeSubscription: true,
  copySubscriptionURL: true, selectServer: true, switchServer: true, checkLatency: true,
  openSubscriptionLink: true,
};

function isCommand(method: unknown): method is Command {
  return typeof method === 'string' && Object.hasOwn(needsValue, method);
}

export async function execute(worker: Worker, method: unknown, value: unknown, detail: unknown): Promise<CommandReply> {
  if (!isCommand(method)) return { error: 'Unknown VPN command.' };
  if (needsValue[method] ? typeof value !== 'string' || value.length > 8192 : value !== undefined) {
    return { error: 'Check the subscription URL or choose a server from the list.' };
  }
  const input = typeof value === 'string' ? value : undefined;
  if (method === 'openSubscriptionLink') {
    if (input !== undefined && (detail === 'website' || detail === 'support')) {
      return openSubscriptionLink(worker, input, detail);
    }
  } else if (method === 'copySubscriptionURL') {
    if (input !== undefined && detail === undefined) return copySubscriptionURL(worker, input);
  } else if (detail === undefined) {
    return worker.request(method, input);
  } else if (method === 'refreshSubscription' && typeof detail === 'string' && detail.length <= 8192) {
    return worker.request(method, input, { url: detail });
  } else if (method === 'removeSubscription' && typeof detail === 'boolean') {
    return worker.request(method, input, { allowDisconnect: detail });
  }
  return { error: 'Check the subscription action and try again.' };
}
