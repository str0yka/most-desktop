import type { VpnClient } from '../../src/shared/vpn';

// @ts-expect-error Opening a link must never expose the URL to the renderer.
const unsafeOpen: VpnClient['openSubscriptionLink'] = async () => 'https://example.org';
// @ts-expect-error Refresh must return the snapshot, including any refresh failure.
const incompleteRefresh: VpnClient['refreshSubscription'] = async () => {};
