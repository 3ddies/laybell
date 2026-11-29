import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/lib/site';

// Let crawlers index the public, shareable surfaces (shop, profiles, posts, music,
// TV) and keep the private/transactional ones out of search results.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/cart', '/purchases', '/messages', '/d/', '/buy/', '/create', '/login'],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
