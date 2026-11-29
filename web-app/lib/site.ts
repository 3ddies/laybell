// The site's public base URL — used for canonical + Open Graph URLs, the sitemap,
// and robots. The branded custom domain, connected 2026-11-29: shop.laybell.app
// resolves (CNAME at GoDaddy → Vercel) and serves with SSL, so shares, canonicals
// and the sitemap all run on it. Override with NEXT_PUBLIC_SITE_URL in Vercel only
// if you need to point these elsewhere. No trailing slash.
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://shop.laybell.app').replace(/\/$/, '');
