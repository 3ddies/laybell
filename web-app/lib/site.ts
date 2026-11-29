// The site's public base URL — used for canonical + Open Graph URLs, the sitemap,
// and robots. Defaults to the branded custom domain (shop.laybell.app). Override
// with NEXT_PUBLIC_SITE_URL in Vercel if you ever need to point these at a
// different domain (e.g. the *.vercel.app URL while DNS for shop.laybell.app is
// still propagating). No trailing slash.
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://shop.laybell.app').replace(/\/$/, '');
