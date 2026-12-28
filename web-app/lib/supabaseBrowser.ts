'use client';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './supabase';

// A single browser client that PERSISTS the session (localStorage) — this is the
// authenticated surface (Tier 2). Same anon key + RLS; the logged-in user's JWT is
// attached automatically once they sign in, so every write is gated by their own
// permissions. (Public Tier-1 pages keep using the no-session server client.)
let client: SupabaseClient | null = null;
export function browserSb(): SupabaseClient {
  if (!client) {
    // In local dev, React StrictMode double-invokes effects, which can wedge
    // supabase-js's Web Locks auth lock (`lock:lb-web-auth` stays held, so
    // getSession() hangs forever and the app sits on "Loading…"). On localhost
    // only, swap in a passthrough lock so auth init never blocks. Production
    // (no StrictMode double-invoke) keeps Supabase's real cross-tab lock.
    const isLocalhost =
      typeof window !== 'undefined' &&
      /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
    client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: 'lb-web-auth',
        ...(isLocalhost
          ? { lock: (async (_name: string, _acquireTimeout: number, fn: () => Promise<any>) => fn()) as any }
          : {}),
      },
    });
  }
  return client;
}
