import type { VpnClient } from '../shared/vpn';

declare global {
  interface Window {
    vpn: VpnClient;
  }
}
