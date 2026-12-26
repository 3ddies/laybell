import { patchPostList, subscribePostEdited, removeFromPostList, subscribePostDeleted } from '../../lib/postEdits';
import {
  View, Text, StyleSheet, TextInput,
  FlatList, TouchableOpacity, Image, Keyboard, ScrollView,
  Animated, Easing, Dimensions, Platform,
} from 'react-native';
import { useState, useEffect, useMemo, useRef } from 'react';
import { useRouter } from 'expo-router';
import { useIsFocused } from '@react-navigation/native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import { SPACING, RADIUS, GRADIENTS, SHADOWS, type ThemePalette } from '../../constants/theme';
import { useTheme, useThemedStyles } from '../../contexts/ThemeContext';
import { useSearchSwipeLock } from '../../contexts/PagerContext';
// ExploreGrid (the original pre-redesign mosaic grid) is kept in the repo but no longer
// imported — the layout switcher was retired in favor of the editorial grid (ExploreGridAlt).
import ExploreGridAlt from '../../components/ExploreGridAlt';
import { postPrivacy } from '../../lib/postPrivacy';
import TrackRow from '../../components/TrackRow';
import FollowButton from '../../components/FollowButton';
import SuggestedAccounts from '../../components/SuggestedAccounts';
import HighlightText from '../../components/HighlightText';
import { maybeRefreshLocation } from '../../lib/location';
import StoryAvatar from '../../components/StoryAvatar';
import BadgeEmblem from '../../components/BadgeEmblem';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { badgeRingColors, chosenTier, specialRingTier, rawTier, tierRank } from '../../lib/badges';
import { postMatchTier, profileMatchTier } from '../../lib/searchRank';
import { attachEngagementCountsAll } from '../../lib/postCounts';
import { usePostOptions } from '../../contexts/PostOptionsContext';
import { fetchBlockedIds } from '../../lib/blocks';
import { useNowPlaying, useAudioControls } from '../../contexts/AudioContext';
import { useTranslation } from '../../contexts/LanguageContext';
import { GENRES as MUSIC_GENRES, GENRE_FILTERS, CONTENT_TAGS, isAudioPost, genreLabel } from '../../lib/genres';
import {
  loadAffinityProfileFast, loadSeenPostIds, recordSeenPostIds, scorePost,
  sortRailByAffinity, EMPTY_PROFILE, type UserAffinityProfile,
} from '../../lib/feedScorer';
import { GridSkeleton, ListRowsSkeleton } from '../../components/Skeleton';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { chromeScrollProps } from '../../lib/feedChrome';
import { createScreenCache } from '../../lib/screenCache';
import { afterHomePaint } from '../../lib/startupGate';

// Genre clusters for the All grid: 4-song stacks titled by genre, cached per
// user. Refreshes every 24h — or every 3h when the user is actively consuming
// from them (2+ cluster plays since the last refresh).
const CLUSTERS_KEY = 'explore_genre_clusters_v4'; // v4: songs carry album title too (v3: album_tracks for de-dup)
const CLUSTERS_TTL_IDLE_MS = 24 * 60 * 60 * 1000;
const CLUSTERS_TTL_ACTIVE_MS = 3 * 60 * 60 * 1000;
const CLUSTERS_ACTIVE_PLAYS = 2;
const CLUSTERS_MAX = 14;

// Each genre's grid, kept for the session so switching back to one paints at once
// and refreshes behind it (lib/screenCache).
const genreCache = createScreenCache<any[]>(16);

type SongCluster = { title: string; songs: any[] };

type Post = {
  id: string; type: string; media_url: string;
  caption: string; created_at: string; user_id: string;
  profiles: { username: string; display_name: string; avatar_url?: string | null };
  likes?: { count: number }[];
  comments?: { count: number }[];
  thumbnail_url?: string | null;
  aspect_ratio?: string | null;
  stream_count?: number;
  save_count?: number;
  cover_url?: string | null;
  genre?: string | null;
};
type Profile = {
  id: string; username: string; display_name: string;
  avatar_url: string | null; badge_tier: string | null; badge_show?: boolean | null;
};

export default function ExploreScreen() {
  const insets = useSafeAreaInsets();
  // Content extends under the (condensable) tab bar — this is the clearance
  // each vertical list adds so its last row still clears the full bar.
  const barClear = 68 + insets.bottom + 24;
  const { show: showOptions } = usePostOptions();
  const { t } = useTranslation();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  // Only the now-playing SLICE (track id + play/pause), never the whole context:
  // this screen used `currentTrack` solely to badge the active row, so the full
  // subscription re-rendered the search list on every buffering / ad / queue tick.
  const { id: playingTrackId, playing: isPlaying, play } = useNowPlaying();
  const { expand } = useAudioControls();
  const [searchQuery, setSearchQuery] = useState('');
  const searchRefs = useRef<Record<string, any>>({}); // per-row nodes for expand-from-row open
  // Search results are sorted/filtered into tabs. One query fetches everything;
  // the tabs filter client-side (no re-query when switching tabs).
  const [searchTab, setSearchTab] = useState<'relevancy' | 'posts' | 'music' | 'videos' | 'accounts'>('relevancy');
  const [searchFocused, setSearchFocused] = useState(false);
  // No tab swiping while the search is in use — with the keyboard up, a
  // horizontal drag is far more likely to be a mistyped gesture than a request
  // to leave the screen (and it would throw the query away).
  useSearchSwipeLock(searchFocused || searchQuery.length > 0);
  const [selectedGenre, setSelectedGenre] = useState('All');
  // Explore shows the editorial grid (components/ExploreGridAlt, variant 'grid3'). The old
  // layout switcher (mosaic components/ExploreGrid + the 'minimal' variant) was retired; both
  // are kept in the repo if we ever want them back.
  // The genre most recently asked for. A slow response for a genre the user has
  // already switched away from is cached, but must not repaint the grid.
  const latestGenreRef = useRef('All');
  const isFocused = useIsFocused();
  const [posts, setPosts] = useState<Post[]>([]);
  // An edit saved on app/edit-post shows here at once (lib/postEdits).
  useEffect(() => subscribePostEdited((id, patch) => setPosts((prev) => patchPostList(prev, id, patch))), []);
  // A post deleted anywhere drops from explore at once (lib/postEdits).
  useEffect(() => subscribePostDeleted((id) => setPosts((prev) => removeFromPostList(prev, id))), []);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [trendingPosts, setTrendingPosts] = useState<Post[]>([]);
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [seenPostIds, setSeenPostIds] = useState<Set<string>>(new Set());
  // Genre rail ordered by user affinity — music genres and the content-type tags
  // (Podcasts / Audiobooks) interleave by relevancy, most-engaged first after
  // "All". Mirrors the Music Discover bar.
  const [orderedGenres, setOrderedGenres] = useState<string[]>([...GENRE_FILTERS, ...CONTENT_TAGS]);
  const affinityProfile = useRef<UserAffinityProfile>(EMPTY_PROFILE);
  const followingSetRef = useRef<Set<string>>(new Set());
  const blockedIdsRef = useRef<Set<string>>(new Set());
  // Genre song clusters (All view) + the cache record they came from, so plays
  // can be counted against the active refresh window.
  const [songClusters, setSongClusters] = useState<SongCluster[]>([]);
  const clustersKeyRef = useRef<string | null>(null);

  // Drop archived posts (archived_at set) and posts from blocked users before
  // ranking/display. archived_at is absent pre-migration → harmless no-op.
  const visiblePosts = (rows: any[] = []) =>
    rows.filter((p) => !p.archived_at && !blockedIdsRef.current.has(p.user_id));

  // Genres change only by tapping a pill — no swipe-to-navigate on Explore.

  // Slide the content in from the travel direction when the genre changes
  // (fired by pill taps and the dwell-swipe alike).
  const genreAnimX = useRef(new Animated.Value(0)).current;
  const prevGenreIdxRef = useRef(0);
  // Guards search-as-you-type against out-of-order responses: each call bumps
  // this, and a response only applies if it's still the latest (last-issued wins,
  // not last-to-resolve).
  const searchSeqRef = useRef(0);
  // The sequence guard alone only stops a superseded RESULT from being applied —
  // the request still completes, and the client still parses a 40-row payload on
  // the JS thread for something already thrown away. Typing six characters
  // quickly meant several of those decoding at once, which is felt directly as
  // dropped frames. Aborting kills them at the socket instead.
  const searchAbortRef = useRef<AbortController | null>(null);
  const abortSearch = () => {
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
  };
  // A screen left mid-search must not leave a request running.
  useEffect(() => abortSearch, []);
  useEffect(() => {
    const idx = orderedGenres.indexOf(selectedGenre);
    if (idx < 0) return;
    if (idx !== prevGenreIdxRef.current) {
      const dir = idx > prevGenreIdxRef.current ? 1 : -1;
      genreAnimX.setValue(dir * Dimensions.get('window').width);
      Animated.timing(genreAnimX, {
        toValue: 0, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true,
      }).start();
    }
    prevGenreIdxRef.current = idx;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedGenre]);

  // Explore mounts at launch with the other tabs but isn't on screen, so its first
  // load waits for Home's first paint (lib/startupGate) — unless it's opened first,
  // which starts it at once.
  const startedRef = useRef(false);
  useEffect(() => {
    if (startedRef.current) return;
    let cancelled = false;
    const start = () => {
      if (cancelled || startedRef.current) return;
      startedRef.current = true;
      setup().catch(() => setLoading(false));
    };
    if (isFocused) start(); else afterHomePaint().then(start);
    return () => { cancelled = true; };
  }, [isFocused]);

  useEffect(() => {
    if (searchQuery.trim().length > 0) {
      // 500ms was long enough that a normal typing cadence fired a full search
      // between words; 350 matches the other search surfaces.
      const t = setTimeout(() => handleSearch(), 350);
      return () => clearTimeout(t);
    } else {
      // Bumping the sequence here is load-bearing: without it a search still in
      // flight when the field is cleared passed the staleness check below and
      // re-populated the results it had just emptied, painting stale rows over
      // the grid.
      searchSeqRef.current += 1;
      abortSearch();
      setProfiles([]); setPosts([]); setSearchTab('relevancy'); setSearching(false);
    }
  }, [searchQuery]);

  async function setup() {
    // The session is already on the phone; getUser() would first ask the auth
    // server to confirm it.
    const { data: { session } } = await supabase.auth.getSession();
    const userId = session?.user?.id ?? null;
    if (userId) setCurrentUserId(userId);
    const seenP = loadSeenPostIds();
    // The grid's request goes out now; ranking waits below for the taste profile,
    // follows and blocks, instead of the request waiting for them.
    const trendingP = queryTrending();

    // Quietly refresh the coarse location if it's on and stale (>1 day) — keeps the
    // "people near you" suggestions current without blocking the feed.
    if (userId) {
      (async () => {
        try {
          const { data } = await supabase.from('profiles').select('location_enabled').eq('id', userId).maybeSingle();
          await maybeRefreshLocation(userId, data?.location_enabled);
        } catch {}
      })();
    }

    // Affinity profile (the phone's copy, refreshed behind) + following list +
    // blocks in parallel
    if (userId) {
      const [profile, followingResult, blocked] = await Promise.all([
        loadAffinityProfileFast(userId, (fresh) => { affinityProfile.current = fresh; }),
        supabase.from('follows').select('following_id').eq('follower_id', userId),
        fetchBlockedIds(),
      ]);
      affinityProfile.current = profile;
      followingSetRef.current = new Set(
        (followingResult.data ?? []).map((f: any) => f.following_id),
      );
      blockedIdsRef.current = blocked;
    }

    // Reorder the genre rail by affinity, keeping "All" pinned first. Genres and
    // the Podcasts/Audiobooks tags are ranked together, so the user's most-engaged
    // category (genre or content type) leads the scroll bar.
    setOrderedGenres(['All', ...sortRailByAffinity([...MUSIC_GENRES, ...CONTENT_TAGS], affinityProfile.current)]);

    const seen = await seenP;
    setSeenPostIds(seen);
    loadGenreClusters(userId, seen); // cached — TTL-checked, non-blocking
    await fetchTrending(seen, trendingP);
  }

  // Display name for a stored (lowercase) genre tag; untagged songs pool
  // under the generic trending title.
  function displayGenre(g?: string | null): string {
    if (!g) return t('explore.trendingSongs');
    const hit = [...MUSIC_GENRES, ...CONTENT_TAGS].find(x => x.toLowerCase() === g.toLowerCase());
    return hit ? genreLabel(hit) : g.charAt(0).toUpperCase() + g.slice(1);
  }

  // Build (or load from cache) the genre clusters for the All grid.
  // Selection: the shared feed scorer (relevance / trending / likes / fresh-
  // ness vs the seen-set) times a modest creator-badge trust boost. The user's
  // most-interacted genres lead, then the order CYCLES — each reappearance of
  // a genre carries its next-best 4 songs — until the pool runs dry.
  // A cached cluster can hold songs that were deleted (or whose author hid their
  // account) since it was built — they'd otherwise stay visible/clickable in the
  // grid for the whole 24h TTL. Cheaply verify the cached ids against live posts
  // (one query) and drop any that are gone, keeping the ≥2-song stack rule.
  async function pruneDeletedClusters(key: string, cached: any) {
    try {
      const clusters: SongCluster[] = cached.clusters ?? [];
      const ids = [...new Set(clusters.flatMap((c: any) => c.songs.map((s: any) => s.id)))];
      if (!ids.length) return;
      const { data } = await supabase
        .from('posts').select('id')
        .in('id', ids).eq('is_public', true).is('archived_at', null);
      if (!data) return;
      const alive = new Set((data as any[]).map((r) => r.id));
      if (ids.every((id) => alive.has(id))) return; // nothing removed — leave the cache as-is
      const pruned = clusters
        .map((c: any) => ({ ...c, songs: c.songs.filter((s: any) => alive.has(s.id)) }))
        .filter((c: any) => c.songs.length >= 2);
      setSongClusters(pruned);
      AsyncStorage.setItem(key, JSON.stringify({ ...cached, clusters: pruned })).catch(() => {});
    } catch {}
  }

  async function loadGenreClusters(userId: string | null, overrideSeen?: Set<string>) {
    const key = `${CLUSTERS_KEY}_${userId ?? 'anon'}`;
    clustersKeyRef.current = key;
    try {
      const raw = await AsyncStorage.getItem(key);
      if (raw) {
        const cached = JSON.parse(raw);
        const ttl = (cached.plays ?? 0) >= CLUSTERS_ACTIVE_PLAYS ? CLUSTERS_TTL_ACTIVE_MS : CLUSTERS_TTL_IDLE_MS;
        if (Date.now() - (cached.refreshedAt ?? 0) < ttl && Array.isArray(cached.clusters) && cached.clusters.length) {
          setSongClusters(cached.clusters);          // instant render
          pruneDeletedClusters(key, cached);         // then drop any since-deleted/hidden songs
          return;
        }
      }
    } catch {}

    const { data } = await supabase
      .from('posts')
      .select('id, type, media_url, caption, cover_url, thumb_url, placeholder, stream_count, genre, created_at, user_id, profiles!posts_user_id_fkey(id, username, display_name, badge_tier), likes(count), comments(count), album_tracks(album_id, albums(title))')
      .eq('is_public', true)
      .is('archived_at', null) // archived songs are hidden from browse/stream (visiblePosts can't catch it — archived_at isn't in this select)
      .is('publish_at', null)
      .eq('type', 'audio')
      .order('stream_count', { ascending: false })
      .limit(160);
    const seen = overrideSeen ?? seenPostIds;
    const now = Date.now();
    const ranked = visiblePosts(data ?? [])
      .map((p: any) => ({
        p,
        s: scorePost(p, affinityProfile.current, followingSetRef.current, seen, now)
          * (1 + 0.05 * tierRank(rawTier(p.profiles))),
      }))
      .sort((a, b) => b.s - a.s);

    // ONE rail per genre, holding ALL of that genre's eligible songs (best-ranked first;
    // the rail scrolls horizontally) — never the same category split across several short
    // rows. Most-interacted genres first; a genre needs ≥2 songs or a lone card looks bare.
    const byGenre: Record<string, any[]> = {};
    for (const { p } of ranked) (byGenre[displayGenre(p.genre)] ||= []).push(p);
    const order = sortRailByAffinity(Object.keys(byGenre), affinityProfile.current);
    const clusters: SongCluster[] = [];
    for (const g of order) {
      if (byGenre[g].length < 2) continue;
      clusters.push({ title: g, songs: byGenre[g] });
      if (clusters.length >= CLUSTERS_MAX) break;
    }

    setSongClusters(clusters);
    AsyncStorage.setItem(key, JSON.stringify({ clusters, refreshedAt: Date.now(), plays: 0 })).catch(() => {});
  }

  // A song played from a cluster — counts toward the 2-play threshold that
  // switches this window's refresh from 24h to 3h.
  function noteClusterPlay() {
    const key = clustersKeyRef.current;
    if (!key) return;
    AsyncStorage.getItem(key).then(raw => {
      if (!raw) return;
      const rec = JSON.parse(raw);
      rec.plays = (rec.plays ?? 0) + 1;
      return AsyncStorage.setItem(key, JSON.stringify(rec));
    }).catch(() => {});
  }

  // The All grid's request, as a started promise. setup() starts it early so it
  // runs alongside the taste profile instead of after it.
  function queryTrending() {
    return Promise.resolve(supabase
      .from('posts')
      .select('*, profiles!posts_user_id_fkey (username, display_name, badge_tier, badge_show, profile_theme), likes(count), comments(count), album_tracks(album_id, albums(title))')
      .eq('is_public', true).is('publish_at', null)
      .order('created_at', { ascending: false })
      .limit(30));
  }

  // `overrideSeen` is passed from setup() before the seenPostIds state update applies.
  async function fetchTrending(overrideSeen?: Set<string>, pending?: ReturnType<typeof queryTrending>) {
    const { data } = await (pending ?? queryTrending());
    if (data) {
      const seen = overrideSeen ?? seenPostIds;
      const now  = Date.now();
      const sorted = visiblePosts(data).sort((a: any, b: any) =>
        scorePost(b, affinityProfile.current, followingSetRef.current, seen, now) -
        scorePost(a, affinityProfile.current, followingSetRef.current, seen, now),
      );
      genreCache.set('All', sorted);
      if (latestGenreRef.current === 'All') {
        setTrendingPosts(sorted as any);
        recordSeenPostIds(sorted.map((p: any) => p.id));
      }
    }
    setLoading(false);
  }

  async function fetchByGenre(genre: string, silent = false, overrideSeen?: Set<string>) {
    latestGenreRef.current = genre;
    // A genre already seen this session paints at once and refreshes behind it.
    const cached = genreCache.get(genre);
    if (cached) setTrendingPosts(cached as any);
    const quiet = silent || !!cached;
    if (!quiet) setLoading(true);
    setSelectedGenre(genre);
    if (genre === 'All') { await fetchTrending(overrideSeen); if (!quiet) setLoading(false); return; }

    let q = supabase
      .from('posts')
      .select('*, profiles!posts_user_id_fkey (username, display_name, badge_tier, badge_show, profile_theme), likes(count), comments(count), album_tracks(album_id, albums(title))')
      .eq('is_public', true).is('publish_at', null)
      .order('created_at', { ascending: false })
      .limit(30);

    // Podcasts / Audiobooks filter by type; music genres filter by genre field.
    if (genre === 'Podcasts') {
      q = q.eq('type', 'podcast');
    } else if (genre === 'Audiobooks') {
      q = q.eq('type', 'audiobook');
    } else {
      q = q.eq('genre', genre.toLowerCase());
    }

    const { data } = await q;
    if (data) {
      const seen = overrideSeen ?? seenPostIds;
      const now  = Date.now();
      const sorted = visiblePosts(data).sort((a: any, b: any) =>
        scorePost(b, affinityProfile.current, followingSetRef.current, seen, now) -
        scorePost(a, affinityProfile.current, followingSetRef.current, seen, now),
      );
      genreCache.set(genre, sorted);
      if (latestGenreRef.current === genre) {
        setTrendingPosts(sorted as any);
        recordSeenPostIds(sorted.map((p: any) => p.id));
      }
    }
    if (!quiet) setLoading(false);
  }

  async function onRefresh() {
    setRefreshing(true);
    // Reload the seen-set so already-shown posts are deprioritised and fresh
    // content surfaces toward the top on every pull-to-refresh.
    const seen = await loadSeenPostIds();
    setSeenPostIds(seen);
    if (selectedGenre === 'All') await fetchTrending(seen);
    else await fetchByGenre(selectedGenre, true, seen);
    loadGenreClusters(currentUserId, seen); // re-checks the 3h/24h window
    setRefreshing(false);
  }

  async function handleSearch() {
    if (!searchQuery.trim()) return;
    const seq = ++searchSeqRef.current;
    abortSearch();
    const ac = new AbortController();
    searchAbortRef.current = ac;
    setSearching(true);

    const q = searchQuery.toLowerCase().trim();

    // Matching accounts — surfaced atop the Relevancy tab and used to also pull
    // their posts. Ordered by how closely the name matches.
    const { data: profData } = await supabase
      .from('profiles')
      .select('id, username, display_name, avatar_url, badge_tier, badge_show, profile_theme, hidden')
      .or(`username.ilike.%${searchQuery}%,display_name.ilike.%${searchQuery}%`)
      .limit(20)
      .abortSignal(ac.signal);
    // A newer keystroke superseded this query while it was in flight — drop it.
    if (seq !== searchSeqRef.current) return;
    // Hidden accounts never appear in search.
    const matched = (profData ?? []).filter((p: any) => !p.hidden);
    // Tier once per profile, not twice per comparison: profileMatchTier
    // lowercases and scans the name each call, and a comparator calls it
    // O(n log n) times.
    const rankedProfiles = matched
      .map((p: any) => ({ p, tier: profileMatchTier(p, q) }))
      .sort((a, b) => b.tier - a.tier)
      .map((x) => x.p);
    setProfiles(rankedProfiles);

    const authorIds = matched.map((p: any) => p.id);
    let query = supabase
      .from('posts')
      // like_count/comment_count are the trigger-maintained columns
      // (post_engagement_counts.sql); attachEngagementCounts reshapes them into
      // the likes[0].count / comments[0].count form the rows are read in, with
      // no read-site change. The old likes(count)/comments(count) aggregates
      // made Postgres run two correlated subqueries per row and inflated the
      // payload the JS thread had to parse right as the user was still typing.
      .select(`
        *,
        profiles!posts_user_id_fkey (username, display_name, avatar_url, badge_tier, badge_show, profile_theme)
      `)
      .eq('is_public', true)
      // Archived posts were fetched, counted against the 40-row budget, then
      // dropped client-side by visiblePosts. Filtering server-side means the
      // budget is spent on rows that can actually appear. (music.tsx already
      // did this.)
      .is('archived_at', null)
      .is('publish_at', null)
      .limit(40)
      .abortSignal(ac.signal);

    if (authorIds.length > 0) {
      query = query.or(`caption.ilike.%${searchQuery}%,user_id.in.(${authorIds.join(',')})`);
    } else {
      query = query.ilike('caption', `%${searchQuery}%`);
    }

    const { data } = await query;
    if (seq !== searchSeqRef.current) return;
    if (data) {
      // Relevancy = closeness of match first, then the post's algorithm score
      // (scorePost). No seen-penalty — the user is actively searching.
      //
      // Scored ONCE per post, then sorted on the precomputed pair. The previous
      // comparator called postMatchTier twice and scorePost twice per
      // comparison — and allocated two throwaway Sets each time — so a 40-row
      // result meant ~400 Set allocations and ~800 date parses in one
      // synchronous burst, landing exactly when the user was mid-word.
      const now = Date.now();
      const noSeen = new Set<string>();
      const rows = attachEngagementCountsAll(visiblePosts(data));
      const scored = rows.map((p: any) => ({
        p,
        tier: postMatchTier(p, q),
        score: scorePost(p, affinityProfile.current, followingSetRef.current, noSeen, now),
      }));
      scored.sort((a, b) => (b.tier - a.tier) || (b.score - a.score));
      setPosts(scored.map((x) => x.p) as any);
    }

    setSearching(false);
  }

  const isSearching = searchQuery.trim().length > 0;
  const hasSearchResults = posts.length > 0 || profiles.length > 0;
  // Both were rebuilt inline on every render. A new array/style identity makes
  // VirtualizedList treat the data as changed and re-render every mounted cell —
  // on EVERY keystroke, since searchQuery lives at the root of this screen.
  const searchTabData = useMemo(() => (
    searchTab === 'posts' ? posts.filter((p: any) => p.type === 'image' || p.type === 'slideshow')
      : searchTab === 'music' ? posts.filter((p: any) => isAudioPost(p.type))
      : searchTab === 'videos' ? posts.filter((p: any) => p.type === 'video')
      : posts
  ), [posts, searchTab]);
  const listContentStyle = useMemo(
    () => [styles.listContent, { paddingBottom: barClear }],
    [styles.listContent, barClear],
  );

  // Tapping (NOT swiping) any non-interactive area of the search results exits
  // search back to Explore — an easy escape hatch when the little "x" is hard to
  // hit. Result rows/tiles keep their own taps; a still tap on empty space exits,
  // while a swipe (finger moved) scrolls the list / does nothing. searchTapRef
  // tracks movement so only a movement-free tap counts.
  const searchTapRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const exitSearch = () => {
    setSearchQuery('');
    setSearchFocused(false);
    Keyboard.dismiss();
  };

  // Highlight ONLY the single result at the very top of the Relevancy tab — the
  // first matching account if any, otherwise the top-ranked post. Everything else
  // renders plain so the highlight reads as a signal, not noise.
  const q = searchQuery.trim().toLowerCase();
  const relevancyTopPostId = (searchTab === 'relevancy' && q && profiles.length === 0 && posts.length > 0)
    ? posts[0].id : null;

  // One account row — reused by the Relevancy header (highlighted) and the
  // dedicated Accounts tab (plain).
  const renderAccount = (acc: any, highlight = false) => (
    <TouchableOpacity key={acc.id} style={styles.accountRow} onPress={() => router.push(`/profile/${acc.id}`)}>
      <StoryAvatar
        userId={acc.id}
        avatarUrl={acc.avatar_url}
        name={acc.display_name}
        size={48}
        badgeRing={specialRingTier(chosenTier(acc)) ? badgeRingColors(chosenTier(acc)) : undefined}
      />
      <View style={styles.accountInfo}>
        <View style={styles.accountNameRow}>
          <HighlightText text={acc.display_name} query={highlight ? searchQuery : undefined} style={[styles.accountName, styles.flexShrink]} highlightStyle={styles.searchHl} numberOfLines={1} />
          <BadgeEmblem profile={acc} size={13} />
        </View>
        <HighlightText text={`@${acc.username}`} query={highlight ? searchQuery : undefined} style={styles.accountUsername} highlightStyle={styles.searchHl} numberOfLines={1} />
      </View>
      <FollowButton userId={acc.id} />
    </TouchableOpacity>
  );

  return (
    <View style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>{t('explore.title')}</Text>
        <View style={styles.headerBtns}>
          {/* Laybell TV — horizontal video hub, beside Communities. */}
          <TouchableOpacity
            style={styles.communitiesBtn}
            onPress={() => router.push('/tv')}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('tv.title')}
          >
            <Ionicons name="tv" size={21} color={colors.text} />
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.communitiesBtn}
            onPress={() => router.push('/communities')}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('explore.communities')}
          >
            <Ionicons name="people" size={22} color={colors.text} />
          </TouchableOpacity>
        </View>
      </View>

      {/* Search */}
      <View style={styles.searchRow}>
        <View style={styles.searchBar}>
          <Ionicons name="search-outline" size={18} color={colors.textTertiary} style={styles.searchIcon} />
          <TextInput
            style={styles.searchInput}
            placeholder={t('explore.searchPlaceholder')}
            placeholderTextColor={colors.textTertiary}
            value={searchQuery}
            onChangeText={setSearchQuery}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
          />
          {(searchQuery.length > 0 || searchFocused) && (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.clear')}
              onPress={() => { setSearchQuery(''); Keyboard.dismiss(); }}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              style={styles.searchClear}
            >
              <Ionicons name="close-circle" size={20} color={colors.textTertiary} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Search tabs: Relevancy · Posts · Music · Videos · Accounts */}
      {isSearching && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.toggleScroll}
          contentContainerStyle={styles.toggleRow}
        >
          {(['relevancy', 'posts', 'music', 'videos', 'accounts'] as const).map(tab => (
            <TouchableOpacity
              key={tab}
              style={[styles.toggleBtn, searchTab === tab && styles.toggleBtnActive]}
              onPress={() => setSearchTab(tab)}
            >
              <Text style={[styles.toggleText, searchTab === tab && styles.toggleTextActive]}>
                {tab === 'posts' ? t('profile.tab.posts')
                  : tab === 'music' ? t('profile.tab.music')
                  : tab === 'videos' ? t('profile.tab.videos')
                  : tab === 'accounts' ? t('explore.tab.accounts')
                  : t('explore.tab.relevancy')}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}

      {/* Genre pills */}
      {!isSearching && (
        <FlatList
          horizontal
          data={orderedGenres}
          keyExtractor={item => item}
          showsHorizontalScrollIndicator={false}
          style={styles.genreFlatList}
          contentContainerStyle={styles.genreList}
          renderItem={({ item }) => {
            const active = selectedGenre === item;
            return active ? (
              <TouchableOpacity onPress={() => fetchByGenre(item)} style={styles.genrePillWrap}>
                <LinearGradient colors={GRADIENTS.primaryWarm} style={styles.genrePillGradient}>
                  <Text style={styles.genreTextActive}>{genreLabel(item)}</Text>
                </LinearGradient>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                style={[styles.genrePillWrap, styles.genrePill]}
                onPress={() => fetchByGenre(item)}
              >
                <Text style={styles.genreText}>{genreLabel(item)}</Text>
              </TouchableOpacity>
            );
          }}
        />
      )}

      {/* Content — slides in from the travel direction on genre change */}
      <Animated.View style={[styles.contentWrap, { transform: [{ translateX: genreAnimX }] }]}>
      {/* The skeleton stands in only when there is genuinely NOTHING to show.
          It used to appear on every `searching` flip, which meant each debounce
          cycle unmounted the whole results list, mounted eight skeleton rows,
          then rebuilt the list from scratch — a full teardown per word typed,
          and the single largest source of the choppiness. Now the previous
          results stay on screen while the next query runs and are replaced in
          place, so refining a search never tears the tree down. */}
      {loading || (searching && !hasSearchResults) ? (
        isSearching ? (
          <ListRowsSkeleton rows={8} trailing />
        ) : (
          <GridSkeleton columns={3} count={12} gap={1.5} padding={0} />
        )
      ) : isSearching ? (
        <View
          style={styles.searchResultsWrap}
          // Claim taps that no result row grabbed; a swipe hands the touch to the
          // list (scroll), and even if it doesn't, `moved` blocks the exit.
          onStartShouldSetResponder={() => true}
          onResponderTerminationRequest={() => true}
          onResponderGrant={(e) => { searchTapRef.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY, moved: false }; }}
          onResponderMove={(e) => {
            const s = searchTapRef.current;
            if (s && (Math.abs(e.nativeEvent.pageX - s.x) > 8 || Math.abs(e.nativeEvent.pageY - s.y) > 8)) s.moved = true;
          }}
          onResponderRelease={() => { if (searchTapRef.current && !searchTapRef.current.moved) exitSearch(); searchTapRef.current = null; }}
          onResponderTerminate={() => { searchTapRef.current = null; }}
        >
        {searchTab === 'accounts' ? (
          <FlatList
            key="accounts"
            data={profiles}
            keyExtractor={item => item.id}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerStyle={[styles.listContent, { paddingBottom: barClear }]}
            {...chromeScrollProps}
            ListEmptyComponent={<Text style={styles.emptyText}>{t('explore.noAccountsFound')}</Text>}
            renderItem={({ item }) => renderAccount(item, false)}
          />
        ) : (
        <FlatList
          key={searchTab}
          data={searchTabData}
          keyExtractor={item => item.id}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={listContentStyle}
          initialNumToRender={8}
          maxToRenderPerBatch={6}
          windowSize={7}
          removeClippedSubviews={Platform.OS === 'android'}
          {...chromeScrollProps}
          ListHeaderComponent={
            searchTab === 'relevancy' && profiles.length > 0 ? (
              <View style={styles.accountsHeader}>
                {profiles.slice(0, 6).map((acc: any, i: number) => renderAccount(acc, i === 0))}
                <View style={styles.accountsDivider} />
              </View>
            ) : null
          }
          ListEmptyComponent={
            <Text style={styles.emptyText}>
              {searchTab === 'posts' ? t('explore.noImagePosts')
                : searchTab === 'music' ? t('explore.noMusicFound')
                : searchTab === 'videos' ? t('explore.noVideosFound')
                : t('explore.noResults')}
            </Text>
          }
          renderItem={({ item }) => {
            // Only the very top relevancy result gets highlighted.
            const hq = item.id === relevancyTopPostId ? searchQuery : undefined;
            return isAudioPost(item.type) ? (
            <TrackRow
              caption={item.caption}
              artist={item.profiles?.display_name}
              username={item.profiles?.username}
              streams={item.stream_count}
              cover={item.cover_url}
              avatarUrl={item.profiles?.avatar_url}
              badgeProfile={item.profiles}
              badgeOwnerId={item.user_id}
              highlightQuery={hq}
              isPlaying={playingTrackId === item.id && isPlaying}
              trackId={item.id}
              onPlay={() => play({ id: item.id, uri: item.media_url, caption: item.caption, artist: item.profiles?.display_name, cover: item.cover_url })}
              onCoverPress={() => { play({ id: item.id, uri: item.media_url, caption: item.caption, artist: item.profiles?.display_name, cover: item.cover_url }); expand(); }}
              onAvatarPress={() => router.push(`/profile/${item.user_id}`)}
              onOptions={() => showOptions({
                postId: item.id,
                isOwn: item.user_id === currentUserId,
                authorId: item.user_id,
                authorName: item.profiles?.username,
                mediaType: item.type ?? 'audio',
                mediaUrl: item.media_url,
                cover: item.cover_url,
                onEdit: () => router.push(`/edit-post/${item.id}`),
                onDeleted: () => setPosts(prev => prev.filter(p => p.id !== item.id)),
                onArchived: () => setPosts(prev => prev.filter(p => p.id !== item.id)),
                onBlocked: () => setPosts(prev => prev.filter(p => p.user_id !== item.user_id)),
              })}
            />
          ) : (
            <TouchableOpacity
              ref={(n) => { if (n) searchRefs.current[item.id] = n; }}
              style={styles.postRow}
              onPress={() => {
                const node = searchRefs.current[item.id];
                const pathname = item.type === 'video' ? '/reel/[id]' : '/post/[id]';
                const seed = JSON.stringify(item);
                if (node?.measureInWindow) {
                  node.measureInWindow((x: number, y: number, width: number, height: number) =>
                    router.push({ pathname, params: { id: item.id, post: seed, src: JSON.stringify({ x, y, width, height }) } }));
                } else {
                  router.push({ pathname, params: { id: item.id, post: seed } });
                }
              }}
              onLongPress={() => showOptions({
                postId: item.id,
                isOwn: item.user_id === currentUserId,
                authorId: item.user_id,
                authorName: item.profiles?.username,
                mediaType: item.type,
                aspect: item.aspect_ratio,
                caption: item.caption,
                thumbnail: item.thumbnail_url,
                onEdit: () => router.push(`/edit-post/${item.id}`),
                onDeleted: () => setPosts(prev => prev.filter(p => p.id !== item.id)),
                onArchived: () => setPosts(prev => prev.filter(p => p.id !== item.id)),
                onBlocked: () => setPosts(prev => prev.filter(p => p.user_id !== item.user_id)),
              })}
            >
              {item.type === 'image' || item.type === 'slideshow' || (item.type === 'video' && item.thumbnail_url) ? (
                <Image source={{ uri: item.type === 'image' ? item.media_url : (item.thumbnail_url || item.media_url) }} style={styles.postThumb} />
              ) : (
                <LinearGradient colors={['#1C0E06', '#120A04']} style={styles.postThumb}>
                  <Ionicons name={item.type === 'audio' ? 'musical-notes' : 'videocam'} size={20} color={colors.primary} />
                </LinearGradient>
              )}
              <View style={styles.postInfo}>
                <HighlightText text={item.caption || t('explore.audioTrack')} query={hq} style={styles.postCaption} highlightStyle={styles.searchHl} numberOfLines={2} />
                <View style={styles.postMeta}>
                  <HighlightText text={`@${item.profiles?.username}`} query={hq} style={styles.postUser} highlightStyle={styles.searchHl} numberOfLines={1} />
                  <BadgeEmblem profile={item.profiles} ownerId={item.user_id} size={11} />
                  {(() => {
                    // Respect the creator's engagement privacy (post_privacy.sql):
                    // drop the like count and/or the comment count per the post's
                    // effective flags; render the block only if something remains.
                    const priv = postPrivacy(item);
                    const likes = priv.hideLikes ? 0 : (item.likes?.[0]?.count || 0);
                    const comments = priv.commentsDisabled ? 0 : (item.comments?.[0]?.count || 0);
                    if (likes + comments <= 0) return null;
                    return (
                      <View style={styles.postStats}>
                        {likes > 0 && <><Ionicons name="heart" size={11} color={colors.like} /><Text style={styles.postStatText}>{likes}</Text></>}
                        {comments > 0 && <><Ionicons name="chatbubble" size={11} color={colors.textTertiary} /><Text style={styles.postStatText}>{comments}</Text></>}
                      </View>
                    );
                  })()}
                </View>
              </View>
              <FollowButton userId={item.user_id} />
              {/* Author's profile picture — tap to open their profile */}
              <TouchableOpacity onPress={() => router.push(`/profile/${item.user_id}`)} hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}>
                {item.profiles?.avatar_url ? (
                  <Image source={{ uri: item.profiles.avatar_url }} style={styles.postAuthorAvatar} />
                ) : (
                  <LinearGradient colors={GRADIENTS.avatar} style={styles.postAuthorAvatar}>
                    <Text style={styles.postAuthorInitial}>{item.profiles?.display_name?.charAt(0).toUpperCase()}</Text>
                  </LinearGradient>
                )}
              </TouchableOpacity>
            </TouchableOpacity>
          );
        }}
        />
        )}
        </View>
      ) : (
        <ExploreGridAlt
          variant="grid3"
          posts={trendingPosts}
          refreshing={refreshing}
          onRefresh={onRefresh}
          songTiles={selectedGenre !== 'All'}
          songClusters={selectedGenre === 'All' ? songClusters : undefined}
          onClusterSongPlay={noteClusterPlay}
          currentUserId={currentUserId}
          header={selectedGenre === 'All' ? <SuggestedAccounts currentUserId={currentUserId} /> : undefined}
          trackChrome
          bottomPad={barClear}
          onPostDeleted={(id) => {
            setTrendingPosts(prev => prev.filter(p => p.id !== id));
            setPosts(prev => prev.filter(p => p.id !== id));
          }}
        />
      )}
      </Animated.View>
    </View>
  );
}

const makeStyles = (colors: ThemePalette) => StyleSheet.create({
  // Absolute-fill (same trick as Home/story-camera): escapes the pager's
  // bar-height scene padding so the grid extends under the condensable bar.
  container: { ...StyleSheet.absoluteFillObject, backgroundColor: colors.background },
  contentWrap: { flex: 1 },
  // Fills the search-results area so taps on empty space (not a result) exit search.
  searchResultsWrap: { flex: 1 },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: SPACING.md, paddingTop: SPACING.xxl + SPACING.sm, paddingBottom: SPACING.sm,
  },
  headerTitle: { color: colors.text, fontSize: 32, fontWeight: '900', letterSpacing: 0.3 },
  headerBtns: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  communitiesBtn: {
    width: 40, height: 40, borderRadius: RADIUS.full,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.surfaceLight, borderWidth: 1, borderColor: colors.border,
  },

  searchRow: { paddingHorizontal: SPACING.md, paddingBottom: SPACING.sm },
  searchBar: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: colors.surfaceLight,
    borderRadius: RADIUS.full,
    borderWidth: 1, borderColor: colors.borderStrong,
    paddingHorizontal: SPACING.md, gap: SPACING.sm,
  },
  searchIcon: { marginRight: -4 },
  searchInput: { flex: 1, paddingVertical: SPACING.sm + 2, color: colors.text, fontSize: 15 },
  searchClear: { padding: 2, marginLeft: 2 },
  searchHl: { color: colors.primary, fontWeight: '800' },
  accountsHeader: {},
  accountsDivider: { height: 0.5, backgroundColor: colors.border, marginVertical: SPACING.sm },

  // Horizontal tab scroller — flexShrink:0 (on the scroller AND each pill) keeps the
  // pills at their content width so they scroll instead of compressing. No explicit
  // flexDirection on the content container: the horizontal ScrollView handles the
  // row layout (forcing flexDirection:'row' here squeezes the children to fit).
  toggleScroll: { flexGrow: 0, flexShrink: 0, marginBottom: SPACING.sm },
  toggleRow: { paddingHorizontal: SPACING.md, gap: SPACING.sm, alignItems: 'center' },
  toggleBtn: {
    flexShrink: 0,
    paddingVertical: SPACING.xs + 2, paddingHorizontal: SPACING.md,
    borderRadius: RADIUS.full, borderWidth: 1, borderColor: colors.border,
  },
  toggleBtnActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  toggleText: { color: colors.textSecondary, fontSize: 13, fontWeight: '500' },
  toggleTextActive: { color: colors.text, fontWeight: '700' },

  genreFlatList: {
    flexShrink: 0,
    flexGrow: 0,
  },
  genreList: {
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    gap: SPACING.sm,
    alignItems: 'flex-start',
  },
  genrePillWrap: {
    flexShrink: 0,
    borderRadius: RADIUS.full,
    overflow: 'hidden',
  },
  genrePill: {
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.md + 2,
    backgroundColor: colors.surfaceLight,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: RADIUS.full,
  },
  genrePillGradient: {
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.md + 2,
    borderRadius: RADIUS.full,
  },
  genreText: { color: colors.textSecondary, fontSize: 13, fontWeight: '500' },
  genreTextActive: { color: colors.text, fontSize: 13, fontWeight: '700' },

  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  listContent: { padding: SPACING.md, gap: SPACING.sm },

  accountRow: {
    flexDirection: 'row', alignItems: 'center',
    padding: SPACING.md,
    backgroundColor: colors.surfaceLight,
    borderRadius: RADIUS.md,
    borderWidth: 1, borderColor: colors.border, gap: SPACING.md,
  },
  accountAvatar: {
    width: 48, height: 48, borderRadius: RADIUS.full,
    backgroundColor: colors.avatarBg,
    alignItems: 'center', justifyContent: 'center', borderWidth: 2,
  },
  accountAvatarText: { color: colors.text, fontSize: 18, fontWeight: '700' },
  accountInfo: { flex: 1 },
  accountNameRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  flexShrink: { flexShrink: 1 },
  accountName: { color: colors.text, fontSize: 15, fontWeight: '700' },
  accountUsername: { color: colors.textSecondary, fontSize: 13, marginTop: 2 },

  postRow: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: colors.surfaceLight,
    borderRadius: RADIUS.md, gap: SPACING.md, paddingRight: SPACING.md,
    borderWidth: 1, borderColor: colors.border, overflow: 'hidden',
  },
  postThumb: { width: 64, height: 64, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  // minWidth 0 so this flex child may actually shrink below its content width;
  // without it a long caption/handle can widen the whole column and push the
  // meta row out from under itself.
  postInfo: { flex: 1, paddingRight: SPACING.xs, minWidth: 0 },
  postCaption: { color: colors.text, fontSize: 14, fontWeight: '500' },
  postMeta: { flexDirection: 'row', alignItems: 'center', marginTop: 4, gap: SPACING.sm, minWidth: 0 },
  // flexShrink 1 makes the HANDLE the one thing that gives. React Native
  // defaults flexShrink to 0, so nothing in this row could shrink and it simply
  // overflowed postInfo — the like/comment counts then slid under the Follow
  // button, which is drawn after them. The handle truncates instead (it already
  // carries numberOfLines=1), and the counts keep their space.
  postUser: { color: colors.textSecondary, fontSize: 12, flexShrink: 1 },
  postStats: { flexDirection: 'row', alignItems: 'center', gap: 3, flexShrink: 0 },
  postStatText: { color: colors.textTertiary, fontSize: 11 },
  postAuthorAvatar: {
    width: 30, height: 30, borderRadius: 15, flexShrink: 0,
    alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceLight,
  },
  postAuthorInitial: { color: '#fff', fontSize: 12, fontWeight: '700' },
  postTypeTag: {
    width: 28, height: 28, borderRadius: RADIUS.full,
    backgroundColor: colors.primary + '18',
    alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  },

  gridContent: { padding: SPACING.xs, gap: SPACING.xs },
  gridItem: {
    flex: 1, margin: SPACING.xs, aspectRatio: 1,
    borderRadius: RADIUS.md, overflow: 'hidden',
    backgroundColor: colors.surfaceLight,
  },
  gridImage: { width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center', gap: SPACING.sm },
  gridCaption: { color: colors.textSecondary, fontSize: 11, textAlign: 'center', paddingHorizontal: SPACING.sm },
  gridOverlay: {
    position: 'absolute', bottom: 0, left: 0, right: 0,
    backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: SPACING.sm, paddingVertical: 4,
  },
  gridUsername: { color: colors.text, fontSize: 11, fontWeight: '600' },
  emptyText: { color: colors.textTertiary, fontSize: 14, textAlign: 'center', marginTop: SPACING.xxl },
});
