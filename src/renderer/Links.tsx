import type { Subscription } from '../shared/vpn';
import type { Store } from './store';

interface Props {
  item: Subscription;
  store: Store;
  unavailable: boolean;
}

export function Links({ item, store, unavailable }: Props) {
  return (
    <div className="subscription-links" hidden={!item.hasWebsiteURL && !item.hasSupportURL}>
      <button className="subscription-website" type="button" hidden={!item.hasWebsiteURL}
        disabled={unavailable} onClick={() => void store.openLink(item.id, 'website')}>Website</button>
      <button className="subscription-support" type="button" hidden={!item.hasSupportURL}
        disabled={unavailable} onClick={() => void store.openLink(item.id, 'support')}>Support</button>
    </div>
  );
}
