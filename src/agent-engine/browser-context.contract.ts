export type BrowserContextPage = {
  tabId: string;
  title: string;
  url: string;
  text: string;
  faviconUrl?: string;
  lastUpdatedAt?: string;
  selectedText?: string;
  headings?: string[];
  links?: string[];
  tables?: string[];
  codeSnippets?: string[];
  metaDescription?: string;
  permissionStatus?: 'ready' | 'loading' | 'permission_unavailable' | 'unsupported';
};

export type BrowserContextSnapshot = {
  shareId?: string;
  activeTabId: string;
  pages: BrowserContextPage[];
  capturedAt: string | null;
};

export type StoredBrowserContext = BrowserContextSnapshot & { expiresAt: number };

export function readStoredBrowserContext(raw: unknown, now = Date.now()): StoredBrowserContext | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (!Array.isArray(value.pages) || typeof value.expiresAt !== 'number' || value.expiresAt <= now) return undefined;
    const pages = [...new Map(value.pages.flatMap((page): Array<[string, BrowserContextPage]> => {
      if (!page || typeof page !== 'object' || Array.isArray(page)) return [];
      const item = page as Record<string, unknown>;
      if (typeof item.tabId !== 'string' || typeof item.title !== 'string' || typeof item.url !== 'string' || typeof item.text !== 'string') return [];
      return [[item.tabId, item as unknown as BrowserContextPage]];
    })).values()].slice(0, 8);
    if (!pages.length) return undefined;
    const activeTabId = typeof value.activeTabId === 'string' && pages.some((page) => page.tabId === value.activeTabId)
      ? value.activeTabId
      : pages[0]!.tabId;
    const capturedAt = typeof value.capturedAt === 'string'
      ? value.capturedAt
      : new Date(value.expiresAt - 15 * 60_000).toISOString();
    return {
      shareId: typeof value.shareId === 'string' ? value.shareId : undefined,
      activeTabId,
      pages,
      capturedAt,
      expiresAt: value.expiresAt,
    };
  } catch { return undefined; }
}

export function publicBrowserContext(context: StoredBrowserContext): BrowserContextSnapshot {
  const { expiresAt: _expiresAt, ...snapshot } = context;
  return snapshot;
}
