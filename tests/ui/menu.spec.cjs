const { test, expect, snapshot, alpha, beta, connected, failure } = require('./window.cjs');

test('popover keyboard navigation, disabled copying and Escape priority', async ({ page, vpn }) => {
  const more = page.locator('.subscription-more').last();
  const copy = page.locator('.copy-subscription').last();
  const remove = page.locator('.remove-subscription').last();
  const menu = page.locator('.subscription-menu').last();
  await vpn.reply('getState', snapshot(1));
  await page.locator('#subscription-trigger').click();
  await more.press('ArrowDown');
  await expect(copy).toBeFocused();
  await expect(copy).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  await expect(menu).toBeVisible();
  for (const [key, next] of [['End', remove], ['ArrowDown', copy], ['ArrowUp', remove], ['Home', copy]]) {
    await page.keyboard.press(key);
    await expect(next).toBeFocused();
  }
  await page.keyboard.press('Tab');
  await expect(menu).toBeHidden();
  await more.press('ArrowUp');
  await expect(remove).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(page.locator('#subscription-trigger')).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator('#subscription-trigger')).toBeFocused();
});

test('one 2500 ms queue for clipboard success, refresh failure and clipboard failure', async ({ page, vpn }) => {
  const more = page.locator('.subscription-more').first();
  const copy = page.locator('.copy-subscription').first();
  const notice = page.locator('.subscription-notice');
  await vpn.reply('getState', snapshot(1));
  await more.click();
  await expect(copy).toBeFocused();
  await vpn.photo('menu');
  await copy.click();
  await vpn.calls(['copySubscriptionURL', 'a']);
  await vpn.reply('copySubscriptionURL');
  await expect(more).toBeFocused();
  await expect(notice).toHaveText('Subscription URL copied.');
  await vpn.emit(snapshot(2, {}, { subscriptionRefresh: failure }));
  await more.click();
  await copy.click();
  await vpn.calls(['copySubscriptionURL', 'a']);
  await vpn.reject('copySubscriptionURL', 'Clipboard failed.');
  for (const message of ['Subscription URL copied.', 'Could not refresh “Alpha”. Refresh failed.', 'Clipboard failed.']) {
    await expect(notice).toHaveText(message);
    await page.clock.runFor(2499);
    await expect(notice).toHaveText(message);
    await page.clock.runFor(1);
  }
  await expect(notice).toBeEmpty();
});

test('active deletion requires confirmation, preserves state on failure, restores focus', async ({ page, vpn }) => {
  const more = page.locator('.subscription-more').first();
  const confirm = page.locator('#confirm-delete');
  async function openDialog() {
    await more.click();
    await page.locator('.remove-subscription').first().click();
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await expect(page.locator('#delete-description')).toHaveText('Deleting “Alpha” will disconnect the VPN.');
    await expect(confirm).toHaveText('Disconnect VPN and delete');
  }
  await vpn.reply('getState', snapshot(1, connected));
  await openDialog();
  await vpn.photo('delete');
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await vpn.calls();
  await openDialog();
  await confirm.click();
  await vpn.calls(['removeSubscription', 'a', true]);
  await vpn.reject('removeSubscription', 'Could not save.');
  await expect(page.locator('.subscription-error').first()).toHaveText('Could not save.');
  await expect(page.locator('article')).toHaveCount(2);
  await expect(page.locator('#connection-status')).toHaveText('Connected');
  await expect(more).toBeFocused();
  await openDialog();
  await confirm.click();
  await vpn.calls(['removeSubscription', 'a', true]);
  await vpn.reply('removeSubscription', snapshot(2, { subscriptions: [beta], selectedId: '' }));
  await expect(page.locator('.subscription-name')).toHaveText(beta.name);
  await expect(page.locator('#connection-status')).toHaveText('Disconnected');
  await expect(page.locator('#subscription-trigger')).toBeFocused();
});

test('inactive removal closes its URL form and leaves global ping running', async ({ page, vpn }) => {
  const latency = { running: true, results: {} };
  await vpn.reply('getState', snapshot(1, { ...connected, latency }));
  await page.locator('.refresh-subscription').last().click();
  await expect(page.locator('#subscription')).toBeFocused();
  await page.locator('.subscription-more').last().click();
  await page.locator('.remove-subscription').last().click();
  await expect(page.locator('#confirm-delete')).toHaveText('Delete subscription');
  await page.locator('#confirm-delete').click();
  await vpn.calls(['removeSubscription', 'b', false]);
  await vpn.reply('removeSubscription', snapshot(2, { ...connected, latency, subscriptions: [alpha] }));
  await expect(page.locator('.subscription-name')).toHaveText('Alpha');
  await expect(page.locator('#subscription-trigger')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#check-all-latency')).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('#connection-status')).toHaveText('Connected');
});

for (const moved of [false, true]) {
  test('C11: active removal waits for disconnect before restoring focus, moved = ' + moved, async ({ page, vpn }) => {
    await vpn.reply('getState', snapshot(1, connected));
    await page.locator('.subscription-more').first().click();
    await page.locator('.remove-subscription').first().click();
    await page.locator('#confirm-delete').click();
    await vpn.calls(['removeSubscription', 'a', true]);
    const remaining = { subscriptions: [beta], selectedId: 'b:0' };
    await vpn.reply('removeSubscription', snapshot(2, { ...remaining, status: 'disconnecting' }));
    const trigger = page.locator('#subscription-trigger');
    await expect(trigger).toBeDisabled();
    const scroll = page.locator('.subscriptions-scroll');
    if (moved) await scroll.focus();
    await vpn.emit(snapshot(3, remaining));
    await expect(trigger).toBeEnabled();
    await expect(moved ? scroll : trigger).toBeFocused();
  });
}
