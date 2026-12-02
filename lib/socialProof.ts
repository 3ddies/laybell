// ─── Social proof ("liked by someone you follow") ────────────────────────────
// The small avatar bubbles Instagram shows on a post when one of YOUR people has
// liked (or, here, reposted) it. This module answers one question efficiently:
// for a batch of feed posts, which accounts the viewer FOLLOWS engaged with each,
// most-recent first. Likes and reposts are already-public actions, so this is all
// plain reads — no RLS change and no SQL migration (it works the moment the JS
// ships). If a scale problem ever appears, this is the natural place to swap in a
// single indexed RPC; the call sites wouldn't change.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabase';

export type ProofKind = 'like' | 'repost';

export type ProofActor = {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  badge_tier?: string | null;
  badge_show?: boolean | null;
  profile_theme?: string | null;
  // The most recent thing this person did to the post (what the badge shows).
  kind: ProofKind;
};

// What a post carries: a few actor profiles to render as avatars, plus the TRUE
// count of distinct followed engagers (so the "+N" on the stack is real, not just
// "how many profiles we happened to hydrate").
export type PostProof = { actors: ProofActor[]; total: number };

const PROFILE_COLS = 'id, username, display_name, avatar_url, badge_tier, badge_show, profile_theme, hidden';
// How many actor PROFILES we hydrate per post — the bubble cycles through these
// faces (one a second). The "+N" uses the full distinct count, not this cap.
const KEEP_AVATARS = 5;
// How many of the viewer's follows we match against. Best-effort social proof:
// a user who follows more than this still gets it for their most-relevant set.
const FOLLOW_CAP = 2000;
// Recent like/repost rows pulled per batch before intersecting with follows. A
// post with more engagement than this since a friend's like simply ages the
// friend's bubble out — which is the correct, recency-ordered behaviour.
const ROWS_PER_QUERY = 400;

// The follow set changes rarely within a session, and every feed batch needs it,
// so cache it briefly rather than re-reading it for each page.
let followCache: { uid: string; ids: Set<string>; at: number } | null = null;
const FOLLOW_TTL = 5 * 60_000;

/** Drop the cached follow set (e.g. after the viewer follows/unfollows someone). */
export function clearFollowingCache() { followCache = null; }

export async function getFollowingSet(viewerId: string): Promise<Set<string>> {
  const now = Date.now();
  if (followCache && followCache.uid === viewerId && now - followCache.at < FOLLOW_TTL) return followCache.ids;
  const ids = new Set<string>();
  const { data, error } = await supabase
    .from('follows').select('following_id').eq('follower_id', viewerId).limit(FOLLOW_CAP);
  if (!error) for (const r of (data ?? []) as any[]) if (r.following_id) ids.add(r.following_id);
  followCache = { uid: viewerId, ids, at: now };
  return ids;
}

function chunk<T>(a: T[], n: number): T[][] {
  const r: T[][] = [];
  for (let i = 0; i < a.length; i += n) r.push(a.slice(i, i + n));
  return r;
}

/**
 * For the given posts, return postId → up to {@link PER_POST} recent followed
 * actors who liked or reposted it, newest first. Degrades to an empty map on any
 * failure (missing table, offline, …) so the feed simply shows no bubbles.
 */
export async function fetchSocialProof(viewerId: string, postIds: string[]): Promise<Map<string, PostProof>> {
  const out = new Map<string, PostProof>();
  if (!viewerId || postIds.length === 0) return out;

  let following: Set<string>;
  try { following = await getFollowingSet(viewerId); } catch { return out; }
  if (following.size === 0) return out;

  type Row = { post_id: string; user_id: string; created_at: string; kind: ProofKind };
  const rows: Row[] = [];
  try {
    for (const ids of chunk(postIds, 60)) {
      const [likes, reposts] = await Promise.all([
        supabase.from('likes').select('post_id, user_id, created_at')
          .in('post_id', ids).order('created_at', { ascending: false }).limit(ROWS_PER_QUERY),
        supabase.from('reposts').select('post_id, user_id, created_at')
          .in('post_id', ids).order('created_at', { ascending: false }).limit(ROWS_PER_QUERY),
      ]);
      for (const r of (likes.data ?? []) as any[]) if (r.post_id && r.user_id) rows.push({ post_id: r.post_id, user_id: r.user_id, created_at: r.created_at, kind: 'like' });
      for (const r of (reposts.data ?? []) as any[]) if (r.post_id && r.user_id) rows.push({ post_id: r.post_id, user_id: r.user_id, created_at: r.created_at, kind: 'repost' });
    }
  } catch { return out; }
  if (rows.length === 0) return out;

  // Newest first across both tables; then keep the first PER_POST distinct
  // followed actors per post (never the viewer themselves).
  rows.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  // Per post, walk newest-first: count every distinct followed engager (for the
  // "+N" total) but only keep the first few ids to hydrate as avatars.
  const perPostActors = new Map<string, { id: string; kind: ProofKind }[]>();
  const perPostSeen = new Map<string, Set<string>>();
  const actorIds = new Set<string>();
  for (const r of rows) {
    if (r.user_id === viewerId || !following.has(r.user_id)) continue;
    let seen = perPostSeen.get(r.post_id);
    if (!seen) { seen = new Set(); perPostSeen.set(r.post_id, seen); }
    if (seen.has(r.user_id)) continue; // one entry per follower (their latest action)
    seen.add(r.user_id);
    const list = perPostActors.get(r.post_id) ?? [];
    perPostActors.set(r.post_id, list);
    if (list.length < KEEP_AVATARS) { list.push({ id: r.user_id, kind: r.kind }); actorIds.add(r.user_id); }
  }
  if (actorIds.size === 0) return out;

  // Hydrate the kept actors in one query; hidden accounts never surface.
  const { data: profs } = await supabase.from('profiles').select(PROFILE_COLS).in('id', Array.from(actorIds));
  const byId = new Map<string, any>();
  for (const p of (profs ?? []) as any[]) if (p && !p.hidden) byId.set(p.id, p);

  for (const [postId, seen] of perPostSeen) {
    const list = perPostActors.get(postId) ?? [];
    const actors: ProofActor[] = [];
    for (const e of list) {
      const p = byId.get(e.id);
      if (!p) continue;
      actors.push({
        id: p.id, username: p.username, display_name: p.display_name, avatar_url: p.avatar_url,
        badge_tier: p.badge_tier, badge_show: p.badge_show, profile_theme: p.profile_theme, kind: e.kind,
      });
    }
    if (actors.length) out.set(postId, { actors, total: seen.size });
  }
  return out;
}

// ─── Dismissed bubbles (persisted) ───────────────────────────────────────────
// Swiping a bubble away should keep it away — across scrolls and app restarts.
const DISMISS_KEY = 'social_proof_dismissed_v1';
const DISMISS_CAP = 500; // most-recent dismissals; bounded so it can't grow forever

export async function loadDismissed(): Promise<Set<string>> {
  try {
    const raw = await AsyncStorage.getItem(DISMISS_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr.filter((x: unknown) => typeof x === 'string') : []);
  } catch { return new Set(); }
}

export async function addDismissed(postId: string): Promise<void> {
  try {
    const cur = await loadDismissed();
    if (cur.has(postId)) return;
    const arr = [postId, ...Array.from(cur)].slice(0, DISMISS_CAP);
    await AsyncStorage.setItem(DISMISS_KEY, JSON.stringify(arr));
  } catch {}
}
