const { test, expect, snapshot, alpha, beta, connected, failure } = require('./window.cjs');

const invalid = 'Enter a provider URL that starts with https:// and has no username or password.';
const encrypted = "Use the provider's original HTTPS subscription URL for encrypted Happ subscriptions.";
const refreshError = 'Could not refresh “Alpha”. Refresh failed.';

test('masked import validates locally, preserves input, retries and focuses the new card', async ({ page, vpn }) => {
  const input = page.locator('#subscription');
  const error = page.locator('#subscription-error');
  const submit = page.locator('#import-button');
  const trigger = page.locator('#subscription-trigger');
  await vpn.reply('getState', snapshot(1, { subscriptions: [], selectedId: '' }));
  await trigger.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute('type', 'password');
  await input.fill('   ');
  await expect(submit).toBeDisabled();
  for (const [url, message] of [
    ['http://example.org', invalid], ['https://u:p@example.org', invalid], ['happ://crypto/test', encrypted],
  ]) {
    await input.fill(url);
    await submit.click();
    await expect(input).toBeFocused();
    await expect(error).toHaveText(message);
  }
  await vpn.calls();
  await vpn.photo('invalid');
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(input).toHaveValue('');
  for (const url of ['https:///example.org', 'https://example.org/%zz']) {
    await input.fill('  ' + url + '  ');
    await input.press('Enter');
    await vpn.calls(['importSubscription', url]);
    await expect(submit).toHaveText('Loading subscription…');
    await expect(submit).toBeDisabled();
    await vpn.reject('importSubscription', 'Invalid provider.');
    await expect(error).toHaveText('Invalid provider.');
    await expect(input).toBeFocused();
  }
  await input.fill('https://example.org');
  await submit.click();
  await vpn.calls(['importSubscription', 'https://example.org']);
  await vpn.photo('import');
  await vpn.reply('importSubscription', snapshot(2));
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.subscription-name').first()).toBeFocused();
});

test('missing URL opens original link form, reports once and preserves user focus', async ({ page, vpn }) => {
  const input = page.locator('#subscription');
  const refresh = page.locator('.refresh-subscription').last();
  const notice = page.locator('.subscription-notice');
  await vpn.reply('getState', snapshot(1));
  await refresh.click();
  await expect(input).toBeFocused();
  await expect(page.locator('#import-title')).toHaveText('Refresh subscription');
  await input.fill('http://example.org');
  await input.press('Enter');
  await expect(page.locator('#subscription-error')).toHaveText(invalid);
  await input.fill('  https://example.org/%zz ');
  await input.press('Enter');
  await vpn.calls(['refreshSubscription', 'b', 'https://example.org/%zz']);
  const failed = snapshot(2, {}, {
    reply: true, subscriptionRefresh: { subscriptionId: 'b', name: beta.name, error: 'Invalid URL.' },
  });
  await vpn.emit(failed);
  await vpn.reply('refreshSubscription', failed);
  await expect(notice).toContainText('Invalid URL.');
  await expect(input).toHaveValue('  https://example.org/%zz ');
  await expect(input).toBeFocused();
  await page.clock.runFor(2500);
  await expect(notice).toBeEmpty();
  await page.keyboard.press('Escape');
  await expect(refresh).toBeFocused();
  await refresh.click();
  await input.fill('https://example.org');
  await input.press('Enter');
  await vpn.calls(['refreshSubscription', 'b', 'https://example.org']);
  const power = page.locator('#connection-button');
  await power.focus();
  await vpn.reply('refreshSubscription', snapshot(3, { subscriptions: [alpha, { ...beta, needsURL: false }] }));
  await expect(page.locator('#subscription-trigger')).toHaveAttribute('aria-expanded', 'false');
  await expect(power).toBeFocused();
});

test('manual and background refresh, stale failure event and retry', async ({ page, vpn }) => {
  const refresh = page.locator('.refresh-subscription').first();
  const notice = page.locator('.subscription-notice');
  await vpn.reply('getState', snapshot(1, connected));
  await refresh.click();
  await vpn.calls(['refreshSubscription', 'a', undefined]);
  await expect(refresh).toBeDisabled();
  await vpn.emit(snapshot(2, { ...connected, refreshingSubscriptionId: 'a' }));
  await expect(refresh).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('.refresh-subscription').last()).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('.next-server')).toHaveCount(6);
  await vpn.photo('refresh');
  const failed = snapshot(3, connected, { subscriptionRefresh: failure });
  await vpn.reply('refreshSubscription', failed);
  await expect(refresh).toBeEnabled();
  await vpn.emit(failed);
  await expect(notice).toHaveText(refreshError);
  await expect(page.locator('#connection-status')).toHaveText('Connected');
  await expect(page.locator('input:checked')).toHaveValue('a:0');
  await expect(page.locator('.subscription-updated').first()).toHaveText('Last updated: 01.03.2026 01:59');
  await vpn.photo('refresh-error');
  await page.clock.runFor(2500);
  await expect(notice).toBeEmpty();
  await refresh.click();
  await vpn.calls(['refreshSubscription', 'a', undefined]);
  await vpn.reply('refreshSubscription', snapshot(4, { ...connected, subscriptions: [{ ...alpha, name: 'Updated' }, beta] }));
  await expect(page.locator('.subscription-name').first()).toHaveText('Updated');
  await expect(refresh).toBeFocused();
  await vpn.emit(snapshot(5, { ...connected, refreshingSubscriptionId: 'a' }));
  await expect(refresh).toBeDisabled();
  await expect(refresh).toHaveAttribute('aria-busy', 'true');
});

test('local dates, expiration, optional fields and unsigned counters', async ({ page, vpn }) => {
  await vpn.reply('getState', snapshot(1));
  const card = page.locator('article').first();
  const traffic = card.locator('.subscription-traffic');
  const expiry = card.locator('.subscription-expiry');
  await expect(card.locator('.subscription-interval')).toHaveText('Auto-refresh: 12 h');
  await expect(traffic).toHaveText('9 PB / ∞');
  await expect(expiry).toHaveText('Expires 01.03.2026');
  await expect(page.locator('article').last().locator('.subscription-metadata > :visible')).toHaveCount(0);
  await page.clock.runFor(1000);
  await expect(expiry).toHaveText('Expired 01.03.2026');
  await vpn.emit(snapshot(2, { subscriptions: [{ ...alpha, usedBytes: '0', expiresAt: '0', updateIntervalHours: '0' }] }));
  await expect(traffic).toHaveText('0 B / ∞');
  await expect(expiry).toHaveText('No expiry');
  await expect(card.locator('.subscription-interval')).toHaveText('Auto-refresh: 0 h');
  await vpn.emit(snapshot(3, { subscriptions: [{ ...alpha, usedBytes: '18446744073709551615', totalBytes: '1000' }] }));
  await expect(traffic).toHaveText('18.4 EB / 1 kB');
});

test('website and support send IDs only, late rejection leaves removed card absent', async ({ page, vpn }) => {
  await vpn.reply('getState', snapshot(1));
  await page.getByRole('button', { name: 'Website' }).click();
  await vpn.calls(['openSubscriptionLink', 'a', 'website']);
  await vpn.reject('openSubscriptionLink', 'Browser failed.');
  await expect(page.locator('.subscription-error').first()).toHaveText('Browser failed.');
  await page.getByRole('button', { name: 'Support' }).click();
  await vpn.calls(['openSubscriptionLink', 'a', 'support']);
  await vpn.emit(snapshot(2, { subscriptions: [beta], selectedId: '' }));
  await expect(page.locator('article')).toHaveCount(1);
  await vpn.reject('openSubscriptionLink', 'Browser failed.');
  await expect(page.locator('.subscription-error:visible')).toHaveCount(0);
  await expect(page.locator('.subscription-name')).toHaveText(beta.name);
});
