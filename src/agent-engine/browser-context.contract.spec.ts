import { describe, expect, it } from 'vitest';
import { publicBrowserContext, readStoredBrowserContext } from './browser-context.contract.js';

const page = (tabId: string) => ({ tabId, title: `Tab ${tabId}`, url: `https://example.test/${tabId}`, text: `Content ${tabId}` });

describe('stored browser context contract', () => {
  it('drops expired contexts and repairs a missing active tab for valid contexts', () => {
    const now = Date.now();
    expect(readStoredBrowserContext(JSON.stringify({ pages: [page('1')], activeTabId: '1', expiresAt: now }), now)).toBeUndefined();

    const context = readStoredBrowserContext(JSON.stringify({ pages: [page('1'), page('2')], activeTabId: 'closed-tab', expiresAt: now + 60_000 }), now);
    expect(context?.activeTabId).toBe('1');
    expect(publicBrowserContext(context!)).toEqual(expect.objectContaining({ pages: [page('1'), page('2')], activeTabId: '1' }));
  });

  it('deduplicates tab identities and caps the collection at eight pages', () => {
    const pages = Array.from({ length: 10 }, (_, index) => page(String(index)));
    pages[1] = page('0');
    const context = readStoredBrowserContext(JSON.stringify({ pages, activeTabId: '9', expiresAt: Date.now() + 60_000 }));
    expect(context?.pages.map(({ tabId }) => tabId)).toEqual(['0', '2', '3', '4', '5', '6', '7', '8']);
    expect(context?.activeTabId).toBe('0');
  });
});
