// The site's public base URL — used for canonical + Open Graph URLs, the sitemap,
// and robots. It points at the CURRENT live domain so shares, canonicals and the
// sitemap all work today. The moment the branded custom domain shop.laybell.app is
// connected in Vercel, switch this over — EITHER set
// NEXT_PUBLIC_SITE_URL=https://shop.laybell.app in the Vercel project (no code
// change, takes effect on the next deploy), OR change the default below. Pointing
// these at a domain before it resolves would break every share preview, so flip it
// only once shop.laybell.app actually loads. No trailing slash.
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://laybell-web.vercel.app').replace(/\/$/, '');
