type NavigationSearchParams = Pick<URLSearchParams, 'get'>;

export const CREATE_LINKS = {
  invoice: '/dashboard/invoices/new',
  quote: '/dashboard/quotes/new',
  receipt: '/purchases?upload=1',
} as const;

/** Match the current workspace without changing URLs or browser history. */
export function isNavigationItemActive(href: string, pathname: string, searchParams: NavigationSearchParams) {
  const [path, query] = href.split('?');

  if (href === '/dashboard?tab=invoices' && pathname.startsWith('/dashboard/invoices/')) return true;
  if (href === '/dashboard?tab=quotes' && pathname.startsWith('/dashboard/quotes/')) return true;
  if (href === '/dashboard?tab=expenses' && /^\/expenses\/[1-9]\d*$/.test(pathname)) return true;

  const isArticleWorkspace = pathname === '/customers/articles' ||
    (pathname === '/customers/import' && searchParams.get('kind') === 'articles');
  if (href === '/customers/articles') return isArticleWorkspace;
  if (href === '/customers' && pathname.startsWith('/customers/')) return !isArticleWorkspace;
  if (href === '/settings' && pathname.startsWith('/settings/')) return true;
  if (pathname !== path) return false;
  if (!query) return path !== '/dashboard' || !searchParams.get('tab');

  const currentTab = searchParams.get('tab');
  return new URLSearchParams(query).get('tab') === (currentTab === 'income' ? 'incomes' : currentTab);
}
