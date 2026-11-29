import type { MetadataRoute } from 'next';
import { sb } from '@/lib/supabase';
import { SITE_URL } from '@/lib/site';

// Tells Google what to crawl. Static surfaces plus every active beat listing, so
// the shop's long tail ("dark trap type beat", a producer's name) can be found in
// search — the organic channel an app-only competitor never gets. RLS limits the
// anon key to active, non-hidden, non-removed listings, so nothing private leaks.
export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const statics: MetadataRoute.Sitemap = [
    { url: `${SITE_URL}`, changeFrequency: 'daily', priority: 1 },
    { url: `${SITE_URL}/market`, changeFrequency: 'daily', priority: 0.9 },
    { url: `${SITE_URL}/music`, changeFrequency: 'daily', priority: 0.7 },
    { url: `${SITE_URL}/tv`, changeFrequency: 'daily', priority: 0.7 },
    { url: `${SITE_URL}/live`, changeFrequency: 'hourly', priority: 0.6 },
    { url: `${SITE_URL}/discover`, changeFrequency: 'daily', priority: 0.6 },
    { url: `${SITE_URL}/explore`, changeFrequency: 'daily', priority: 0.6 },
  ];

  let listings: MetadataRoute.Sitemap = [];
  try {
    const { data } = await sb()
      .from('shop_listings')
      .select('id,created_at')
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(5000);
    listings = (data || []).map((l: { id: string; created_at: string }) => ({
      url: `${SITE_URL}/listing/${l.id}`,
      lastModified: l.created_at,
      changeFrequency: 'weekly' as const,
      priority: 0.6,
    }));
  } catch {
    // A failed query just yields a static-only sitemap — never a build error.
  }

  return [...statics, ...listings];
}
