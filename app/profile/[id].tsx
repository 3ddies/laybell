import { isFilm, filmName, fmtRuntime } from '../../lib/tv';
import {
  View, Text, StyleSheet, TouchableOpacity,
  ScrollView, ActivityIndicator, RefreshControl, PanResponder, type RefreshControlProps,
  Animated, Easing, Dimensions,
} from 'react-native';
// Content thumbnails use expo-image: memory+disk cached, so re-renders and
// remounts repaint instantly instead of flashing (RN's core Image flickers when
// list rows re-render with fresh source objects under the new architecture).
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useState, useRef, type ReactElement } from 'react';
import { FlashList } from '@shopify/flash-list';
import Reanimated from 'react-native-reanimated';
import PagerView from 'react-native-pager-view';
import { GestureDetector } from 'react-native-gesture-handler';
import { orderProfileTabs, tabContent } from '../../lib/profileTabOrder';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { useIsFocused } from '@react-navigation/native';
import { isAudioPost } from '../../lib/genres';
import { useAudio } from '../../contexts/AudioContext';
import { useAudioPlayer } from '../../hooks/useAudioPlayer';
import { supabase } from '../../lib/supabase';
import { SPACING, RADIUS, quietText, type ThemePalette } from '../../constants/theme';
import { useTheme, useThemedStyles } from '../../contexts/ThemeContext';
import { useTranslation } from '../../contexts/LanguageContext';
import TranslatableText from '../../components/TranslatableText';
import VideoThumb from '../../components/VideoThumb';
import ProfileGridTile, { gridGeometry } from '../../components/ProfileGridTile';
import TrackRow from '../../components/TrackRow';
import { type FeaturedItem, resolveFeatured } from '../../lib/musicFeatured';
import FeaturedRotator from '../../components/FeaturedRotator';
import { fetchSpotlightedPostIds } from '../../lib/spotlight';
import StoryAvatar from '../../components/StoryAvatar';
import StorybookShelf from '../../components/StorybookShelf';
import { openAvatarViewer } from '../../lib/imageViewer';
import BadgeEmblem from '../../components/BadgeEmblem';
import ProfileQRModal from '../../components/ProfileQRModal';
import { resolveRingColors, resolveBannerColors, chosenTier, specialRingTier, rawTier } from '../../lib/badges';
import { activePublicIds, fetchFirstTrackCovers } from '../../lib/playlists';
import { type Album, albumCover, fetchAlbums } from '../../lib/albums';
import GuardedRail from '../../components/GuardedRail';
import { countLabel } from '../../lib/i18n';
import { displayUrl } from '../../lib/profileOptions';
import { useLinkGuard } from '../../contexts/LinkGuardContext';
import { useListenMode } from '../../contexts/ListenModeContext';
import { activeLayout, usedPostIds } from '../../lib/pageLayout';
import ProfileLayoutGrid from '../../components/ProfileLayoutGrid';
import { isSlideshow } from '../../lib/slideshow';
import { createNotification } from '../../lib/createNotification';
import { hasOpenShop } from '../../lib/shop';
import { recordProfileView } from '../../lib/profileViews';
import { usePostOptions } from '../../contexts/PostOptionsContext';
// The app's one celebratory gradient, shared rather than copied — see components/FollowButton.
import { LISTEN_FILL } from '../../components/ListenButton';
import { useFollow } from '../../contexts/FollowContext';
import { ProfileSkeleton } from '../../components/Skeleton';
import { createScreenCache } from '../../lib/screenCache';
import { useScrollAwayHeader } from '../../hooks/useScrollAwayHeader';

// FlashList wrapped as a Reanimated animated component so the scroll-away
// header's UI-thread scroll handler can attach to the grids.
const AnimatedFlashList = Reanimated.createAnimatedComponent(FlashList);

type Profile = {
  id: string; username: string; display_name: string;
  bio: string | null; avatar_url: string | null; badge_tier: string;
  link?: string | null; title?: string | null; shop_display?: 'button' | 'rail' | null;
};
type Stats = { followers: number; following: number; posts: number };

const TABS = [
  { key: 'posts', label: 'Posts' },
  { key: 'music', label: 'Music' },
  { key: 'videos', label: 'Videos' },
  { key: 'reposts', label: 'Reposts' },
  { key: 'playlists', label: 'Playlists' },
];
const TAB_KEYS = TABS.map(t => t.key);
const SCREEN_W = Dimensions.get('window').width;
// Films shelf geometry — 16:9, two across, matching Laybell TV's tiles.
const FILM_GAP = 8;
const FILM_W = (SCREEN_W - SPACING.md * 2 - FILM_GAP) / 2;
const FILM_H = Math.round(FILM_W * (9 / 16));

// The grid pages' squares (components/ProfileGridTile). Posts and Reposts run
// edge to edge with 2pt gutters — a contact sheet. Clips under a films shelf are
// inset to the page margin the labels and posters use, share the shelf's gap
// (so the two read as one tab rather than two stacked grids), and round their
// corners to match the posters: sharp corners belong to a grid that runs edge to
// edge; once it is inset and gapped they read as unfinished.
const GRID_BLEED = gridGeometry(0, 2);
const GRID_INSET = gridGeometry(SPACING.md, FILM_GAP, RADIUS.sm);
// The page's non-square first row (custom layout, films shelf) — see renderGridPage.
const GRID_HEADER = { id: '__header', __header: true };
const gridKey = (item: any) => item.id;
const gridItemType = (item: any) => (item.__header ? 'header' : 'tile');
const spanGridHeader = (layout: { span?: number }, item: any) => { if (item.__header) layout.span = 3; };


// Profiles seen this session paint at once on a revisit and refresh behind
// (lib/screenCache). The cached copy follows every change made while the profile
// was open — a follow, a removed post — so a revisit never shows an older state.
type ProfileSnapshot = {
  profile: Profile | null; stats: Stats; posts: any[]; spotlightIds: Set<string>; albums: Album[];
  reposts: any[]; publicPlaylists: any[]; isFollowing: boolean; followsMe: boolean;
  currentUserId: string | null;
};
const profileCache = createScreenCache<ProfileSnapshot>(24);

export default function PublicProfileScreen() {
  const { id, tab: tabParam, song: songParam } = useLocalSearchParams<{ id: string; tab?: string; song?: string }>();
  const { colors, mode } = useTheme();
  const { t } = useTranslation();
  const linkGuard = useLinkGuard();
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const isFocused = useIsFocused();
  const { playQueue, expand } = useAudio();
  const { confirmLeaveListen } = useListenMode();
  const { playingId } = useAudioPlayer();
  const { show: showOptions } = usePostOptions();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [stats, setStats] = useState<Stats>({ followers: 0, following: 0, posts: 0 });
  const [posts, setPosts] = useState<any[]>([]);
  // Post ids with a LIVE spotlight → a subtle sparkle on their grid thumbnail.
  const [spotlightIds, setSpotlightIds] = useState<Set<string>>(new Set());
  const [albums, setAlbums] = useState<Album[]>([]);
  const [reposts, setReposts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [qrVisible, setQrVisible] = useState(false);
  const [isFollowing, setIsFollowing] = useState(false);
  const [followsMe, setFollowsMe] = useState(false); // does this profile follow me back?
  const [hasShop, setHasShop] = useState(false); // open shop → green Shop button
  const [shopPreview, setShopPreview] = useState<{ id: string; cover_url: string | null }[]>([]); // covers for the 'rail' display
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState('posts');
  const [followLoading, setFollowLoading] = useState(false);
  // This user's ACTIVE public playlists (locked over-limit ones stay hidden).
  const [publicPlaylists, setPublicPlaylists] = useState<any[]>([]);

  // The profile card + tab strip scroll away as the active tab's feed scrolls —
  // one absolute header layer, native-driver scroll-linked (useScrollAwayHeader).
  const { onScrollForTab, onOverlayLayout, overlayH, headerStyle, setTabRef, pinOthersTo, headerPan } = useScrollAwayHeader(TAB_KEYS, activeTab);

  // This screen writes its own follow row (it owns the follower count and the
  // private-post visibility that depend on it), so it has to tell the shared
  // context — otherwise every Follow button outside this screen keeps its old
  // label until the app restarts.
  const { syncFollow } = useFollow();

  // Per-thumbnail nodes so opening a post/reel can expand out of the tapped cell.
  const gridRefs = useRef<Record<string, any>>({});

  // Handlers for the grid squares (components/ProfileGridTile). The squares are
  // memoized, so they get functions that never change and reach the latest
  // render's code through these refs. Up here with the other hooks: below the
  // loading return, a hook would run on some renders and not on others.
  const gridPressRef = useRef<(post: any, tabKey: string, node: any) => void>(() => {});
  const onGridPress = useCallback((post: any, tabKey: string, node: any) => gridPressRef.current(post, tabKey, node), []);

  // ── Sub-tab navigation: Music-page pattern, NO pager ──────────────────────
  // The sub-tabs used to live in a PagerView whose page 0 was a blank dismiss
  // page — which made exiting a visible two-part motion. The pager is GONE:
  // one fling PanResponder on the page ROOT steps the sub-tabs (with the same
  // slide-in animation as the Music pills), and a right-fling on Posts goes
  // straight back — there is no page 0 to reveal. Taps and vertical scrolls
  // are untouched (decisive horizontal moves only).
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  // Sub-tab ORDER follows what this profile has — Posts pinned first, the rest
  // ranked by content. See the twin block in app/(tabs)/profile.tsx; the PAGES
  // below are deliberately left in their authored order (display:none makes
  // their DOM order invisible).
  const orderedKeys = useMemo(() => orderProfileTabs(
    TAB_KEYS,
    {
      music: tabContent(posts.filter((p: any) => p.type === 'audio')),
      videos: tabContent(posts.filter((p: any) => p.type === 'video')),
      reposts: tabContent(reposts),
      playlists: tabContent(publicPlaylists),
    },
    posts.length > 0,
    // Playlists and Reposts are SHOWCASES — nothing is created or managed from
    // them — so an empty one is a labelled dead end. Music and Posts are never
    // hidden: they are what a profile IS, and their emptiness is information.
    ['playlists', 'reposts'],
  ), [posts, reposts, publicPlaylists]);
  const orderedKeysRef = useRef(orderedKeys);
  orderedKeysRef.current = orderedKeys;
  const orderedTabs = useMemo(
    () => orderedKeys.map((k) => TABS.find((tb) => tb.key === k)).filter(Boolean) as typeof TABS,
    [orderedKeys],
  );
  // A tab can now VANISH under the reader — the profile's last repost removed,
  // its only public playlist made private, or simply the data arriving after
  // first paint. Left pointing at a key no longer in the strip, activeTab
  // selects nothing and the page renders blank with no tab lit.
  useEffect(() => {
    if (!orderedKeys.includes(activeTab)) setActiveTab('posts');
  }, [orderedKeys, activeTab]);

  // Deep-link from a DJ-edit "original artist" credit: open the Music tab once (when this
  // artist has one). renderMusicList reads the `song` param to surface + highlight the track.
  const deepTabHandledRef = useRef(false);
  useEffect(() => {
    if (deepTabHandledRef.current) return;
    const wantMusic = (Array.isArray(tabParam) ? tabParam[0] : tabParam) === 'music';
    if (wantMusic && orderedKeys.includes('music')) { deepTabHandledRef.current = true; setActiveTab('music'); }
  }, [tabParam, orderedKeys]);

  // ── Sub-tab content: a real finger-following pager (the Instagram feel) ──────
  // A native PagerView owns the horizontal swipe, so the grids track the finger
  // 1:1 and snap from one to the next — the fluid "scroll between pages" feel —
  // and its backing scroll view DELAYS touches to the grids, so starting a swipe
  // on a tile no longer flashes its press state; only a real tap does. The pinned
  // header is its own layer ABOVE the pager, so it never slides, only the grids
  // move under it. Pages are laid out in orderedKeys order — the same order the
  // tabs use — so a swipe is always a one-tab move; all pages stay mounted
  // (offscreenPageLimit) so none re-paints on reveal.
  //
  // activeTab stays the source of truth: a tab tap (or a deep link) sets it and
  // the effect drives the pager to match; a swipe moves the pager and
  // onPageSelected writes activeTab back. pagerPosRef guards that round trip so
  // neither direction loops or fights the other.
  const pagerRef = useRef<PagerView>(null);
  const pagerPosRef = useRef(Math.max(0, orderedKeys.indexOf(activeTab)));
  // Live swipe position (0 = first tab … N-1 = last), updated every frame of a
  // drag. The tab bar's sliding underline and its label colour cross-fade read off
  // this, so the active tab resolves continuously under the finger instead of
  // flipping on release. Core Animated / JS-driven, like the followers⇄following
  // switcher — onPageScroll already crosses the bridge, so a native driver on top
  // buys nothing. tabsRowW (measured) turns the position into a pixel offset;
  // tabs are equal-width, so each slot is just the row width over the tab count.
  const pagerScrollX = useRef(new Animated.Value(Math.max(0, orderedKeys.indexOf(activeTab)))).current;
  const [tabsRowW, setTabsRowW] = useState(Dimensions.get('window').width);
  const onPageScroll = useCallback((e: { nativeEvent: { position: number; offset: number } }) => {
    pagerScrollX.setValue(e.nativeEvent.position + e.nativeEvent.offset);
  }, [pagerScrollX]);
  const onPageSelected = useCallback((e: { nativeEvent: { position: number } }) => {
    const pos = e.nativeEvent.position;
    pagerPosRef.current = pos;
    pagerScrollX.setValue(pos); // land exactly on the integer when it settles
    const key = orderedKeysRef.current[pos];
    if (key) setActiveTab(key);
  }, [pagerScrollX]);
  useEffect(() => {
    const i = Math.max(0, orderedKeys.indexOf(activeTab));
    if (i !== pagerPosRef.current) {
      pagerPosRef.current = i;
      // This effect only fires for a TAP or deep link (a swipe moves the pager
      // itself and writes activeTab back via onPageSelected, where i already
      // matches). A tap should land instantly — tabs are peers, no travel — so
      // use setPageWithoutAnimation; the finger-driven swipe keeps PagerView's
      // own native slide.
      pagerRef.current?.setPageWithoutAnimation(i);
    }
  }, [activeTab, orderedKeys]);

  // One step per gesture — armed on grant, spent the moment a step fires.
  const swipeFiredRef = useRef(false);

  // Step the sub-tab (or exit) for a decisive horizontal gesture. The EXIT
  // (popping the screen) only ever runs on release — navigating away under a
  // live finger is glitch-prone — so mid-gesture calls pass allowExit=false.
  const stepForGesture = (dx: number, allowExit: boolean) => {
    const keys = orderedKeysRef.current;
    const idx = keys.indexOf(activeTabRef.current);
    if (dx < 0) {
      if (idx < keys.length - 1) { swipeFiredRef.current = true; setActiveTab(keys[idx + 1]); }
    } else if (idx === 0) {
      if (allowExit && router.canGoBack()) { swipeFiredRef.current = true; router.back(); }
    } else {
      swipeFiredRef.current = true; setActiveTab(keys[idx - 1]);
    }
  };

  // While a finger is on a horizontal rail inside the page — currently the
  // albums shelf — the page responder stands down so the rail scrolls instead of
  // stepping the sub-tab. Only while the rail can scroll (components/GuardedRail):
  // a shelf too short to scroll must not dead-zone the page's swipes.
  //
  // Same-axis competitors: a horizontal scroller inside a horizontal gesture
  // owner. No threshold can separate them, because the two gestures are the same
  // gesture; one has to declare itself out. This screen had no such guard at
  // all, so flicking through albums stepped the sub-tab — and on the FIRST tab a
  // rightward flick runs the exit branch above, which pops the screen. Scrolling
  // a shelf could navigate away from the profile.
  //
  // Set on touch start, cleared on end AND cancel — cancel being the one that
  // matters, since a rail that loses the touch gets a cancel rather than an end
  // and a flag stuck true would silently disable sub-tab swiping. Same set/clear
  // the tabs row uses on the own-profile screen.
  const hRailTouchRef = useRef(false);

  const pageSwipePan = useRef(PanResponder.create({
    // Forgiving dominance bar (1.25×) so slightly diagonal side-swipes register.
    onMoveShouldSetPanResponder: (_e, g) =>
      !hRailTouchRef.current &&
      Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.25,
    onPanResponderGrant: () => { swipeFiredRef.current = false; },
    // Once claimed, never surrender mid-gesture — a child stealing the responder
    // meant the release handler never ran and the swipe silently vanished.
    onPanResponderTerminationRequest: () => false,
    // Fire the step the moment the gesture is DECISIVE (distance or flick) —
    // not on finger lift — so the switch starts with no perceptible delay.
    onPanResponderMove: (_e, g) => {
      if (swipeFiredRef.current) return;
      if (Math.abs(g.dx) < 40 && Math.abs(g.vx) < 0.3) return;
      stepForGesture(g.dx, false);
    },
    onPanResponderRelease: (_e, g) => {
      if (swipeFiredRef.current) return;
      if (Math.abs(g.dx) < 40 && Math.abs(g.vx) < 0.3) return;
      stepForGesture(g.dx, true);
    },
  })).current;

  useEffect(() => {
    const cached = profileCache.get(String(id));
    if (cached) {
      setProfile(cached.profile);
      setStats(cached.stats);
      setPosts(cached.posts);
      setSpotlightIds(cached.spotlightIds);
      setAlbums(cached.albums);
      setReposts(cached.reposts);
      setPublicPlaylists(cached.publicPlaylists);
      setIsFollowing(cached.isFollowing);
      setFollowsMe(cached.followsMe);
      if (cached.currentUserId) setCurrentUserId(cached.currentUserId);
      setLoading(false);
    }
    setup().catch(() => { setLoading(false); setRefreshing(false); });
  }, [id]);
  useEffect(() => {
    if (loading) return;
    profileCache.set(String(id), {
      profile, stats, posts, spotlightIds, albums, reposts, publicPlaylists, isFollowing, followsMe, currentUserId,
    });
  }, [id, loading, profile, stats, posts, spotlightIds, albums, reposts, publicPlaylists, isFollowing, followsMe, currentUserId]);

  // Shop button gate: RLS only exposes shops that are open (or your own).
  useEffect(() => {
    if (!id) return;
    let active = true;
    hasOpenShop(String(id)).then((v) => { if (active) setHasShop(v); }).catch(() => {});
    return () => { active = false; };
  }, [id]);

  // Cover previews for the shop rail — fetched for visitors AND for the owner's
  // own profile now that the rail shows there too.
  useEffect(() => {
    if (!id || profile?.shop_display !== 'rail') { setShopPreview([]); return; }
    let active = true;
    supabase
      .from('shop_listings')
      .select('id, cover_url')
      .eq('user_id', String(id))
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(4)
      .then(({ data }) => { if (active) setShopPreview((data as { id: string; cover_url: string | null }[]) ?? []); });
    return () => { active = false; };
  }, [id, profile?.shop_display]);

  // "Viewed your profile" — record this view (profile_views.sql). The RPC no-ops
  // for self, for a viewer who hasn't opted in, and across a block, so it's safe
  // to fire on every open of someone else's profile.
  useEffect(() => {
    if (currentUserId && id && currentUserId !== id) recordProfileView(String(id));
  }, [id, currentUserId]);

  async function setup() {
    // The session is already on the phone; getUser() would first ask the auth
    // server to confirm it — a round trip in front of every profile open.
    const { data: { session } } = await supabase.auth.getSession();
    const currentUser = session?.user ?? null;
    if (currentUser) setCurrentUserId(currentUser.id);

    const [profileRes, followersRes, followingRes, postsCountRes, postsRes, followCheckRes, followsMeRes, repostsRes, playlistsRes] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', id).single(),
      supabase.from('follows').select('*', { count: 'exact', head: true }).eq('following_id', id),
      supabase.from('follows').select('*', { count: 'exact', head: true }).eq('follower_id', id),
      // Exclude archived posts so the count matches the grid (which filters them too).
      supabase.from('posts').select('*', { count: 'exact', head: true }).eq('user_id', id).is('archived_at', null).is('publish_at', null),
      supabase.from('posts').select('*').eq('user_id', id).is('publish_at', null).order('created_at', { ascending: false }),
      currentUser
        ? supabase.from('follows').select('*').eq('follower_id', currentUser.id).eq('following_id', id).maybeSingle()
        : Promise.resolve({ data: null }),
      currentUser
        ? supabase.from('follows').select('*').eq('follower_id', id).eq('following_id', currentUser.id).maybeSingle()
        : Promise.resolve({ data: null }),
      supabase.from('reposts').select('created_at, posts(id, type, media_url, caption, is_public, archived_at, thumbnail_url, cover_url, hide_like_count_eff, comments_disabled_eff, hide_save_count_eff, profiles!posts_user_id_fkey(display_name))').eq('user_id', id).order('created_at', { ascending: false }).limit(100),
      supabase.from('playlists').select('*').eq('user_id', id).eq('is_public', true).order('play_count', { ascending: false }),
    ]);

    if (profileRes.data) setProfile(profileRes.data);
    setStats({ followers: followersRes.count || 0, following: followingRes.count || 0, posts: postsCountRes.count || 0 });
    const following = !!followCheckRes.data;
    const followsMeNow = !!followsMeRes.data;
    if (postsRes.data) {
      // Private ("friends only") posts are visible to the owner and to FRIENDS
      // (mutual follows); everyone else — including one-directional followers —
      // sees public only. Archived posts (archived_at set) are hidden too.
      const isFriend = following && followsMeNow;
      const canSeePrivate = isFriend || currentUser?.id === id;
      const visible = postsRes.data.filter((p: any) => (p.is_public || canSeePrivate) && !p.archived_at);
      setPosts(visible);
      fetchSpotlightedPostIds(visible.map((p: any) => p.id)).then(setSpotlightIds);
    }
    // Albums. Fire-and-forget with a swallowed failure, because this is the ONE
    // profile query that can fail on a database where albums.sql has not been
    // run — and a shelf that is not there yet must not take the profile with it.
    fetchAlbums(String(id)).then(setAlbums).catch(() => setAlbums([]));
    // Reposts are public — only surface the reposted posts that are themselves
    // public (so a private post can't leak through someone else's repost), and
    // never an archived one: the database hides everyone else's, and this hides a
    // post of yours they reposted before you archived it.
    setReposts((repostsRes.data ?? []).map((r: any) => r.posts).filter((p: any) => p && p.is_public && !p.archived_at));
    setIsFollowing(following);
    setFollowsMe(followsMeNow);
    // Public playlists showcase: only those holding an active badge slot, faced
    // with their first track's cover. Degrades to empty pre-migration. The covers
    // are one more round trip that only the Playlists tab shows, so the profile
    // paints now and they fill in behind it — they used to hold the whole page.
    const pls = playlistsRes.data ?? [];
    const shown = pls.filter((p: any) => activePublicIds(pls as any, rawTier(profileRes.data)).has(p.id));
    // Covers already on screen (a cached visit) stay until the new ones land.
    setPublicPlaylists((prev) => {
      const had = new Map(prev.map((p: any) => [p.id, p.cover]));
      return shown.map((p: any) => ({ ...p, cover: had.get(p.id) ?? null }));
    });
    setLoading(false);
    setRefreshing(false);
    try {
      const covers = await fetchFirstTrackCovers(shown.map((p: any) => p.id));
      setPublicPlaylists(shown.map((p: any) => ({ ...p, cover: covers[p.id] ?? null })));
    } catch {}
  }

  async function handleFollow() {
    if (!currentUserId || followLoading) return;
    setFollowLoading(true);

    if (isFollowing) {
      await supabase.from('follows').delete().eq('follower_id', currentUserId).eq('following_id', id);
      setIsFollowing(false);
      syncFollow(String(id), false);
      setStats(prev => ({ ...prev, followers: prev.followers - 1 }));
    } else {
      await supabase.from('follows').insert({ follower_id: currentUserId, following_id: id });
      // If they already follow me, following back makes us friends → notify as such.
      createNotification({ userId: id as string, actorId: currentUserId, type: followsMe ? 'friend' : 'follow' });
      setIsFollowing(true);
      syncFollow(String(id), true);
      setStats(prev => ({ ...prev, followers: prev.followers + 1 }));
    }
    setFollowLoading(false);
  }

  if (loading) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        <ProfileSkeleton />
      </View>
    );
  }

  // Hidden accounts are invisible to everyone but themselves (their content is
  // already gone from feeds via the restrictive policies — this blocks the
  // profile page itself).
  if ((profile as any)?.hidden && currentUserId !== id) {
    return (
      <View style={[styles.loadingContainer, { gap: SPACING.sm, padding: SPACING.xl }]}>
        <Ionicons name="eye-off-outline" size={44} color={colors.textTertiary} />
        <Text style={{ color: colors.text, fontSize: 17, fontWeight: '700' }}>{t('profile.unavailable')}</Text>
        <TouchableOpacity onPress={() => router.back()} style={{ padding: SPACING.sm }}>
          <Text style={{ color: colors.primary, fontSize: 15, fontWeight: '600' }}>{t('profile.goBack')}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const isOwnProfile = currentUserId === id;
  const isFriend = isFollowing && followsMe;
  const followLabel = isFriend ? t('profile.friends') : isFollowing ? t('profile.followingBtn') : followsMe ? t('profile.followBack') : t('profile.follow');
  // FOUR STATES, FOUR LOOKS — the same ones the pill in the feeds wears
  // (components/FollowButton explains why each is what it is). This button used
  // to paint Follow and Follow-back the same brand orange, so the rarest, most
  // wanted tap in the app looked like the commonest one.
  const isFollowBack = !isFollowing && followsMe;
  const isFollowNew = !isFollowing && !followsMe;
  // The solid state inverts on light: a white pill on off-white paper vanishes.
  const followStops: readonly [string, string] = mode === 'light'
    ? ['#2E2E36', '#16161A']
    : ['#FFFFFF', '#E3E3E9'];
  const ownerTier = chosenTier(profile);
  const ringColors = resolveRingColors(profile, ownerTier);
  const bannerColors = resolveBannerColors(ownerTier, colors.background);
  // Active tab underline + text + glow take the owner's emblem-theme color, so
  // visitors see the owner's tier color on their profile too.
  const tabAccent = ownerTier ? ringColors[0] : colors.primary;
  // The owner's custom Posts-grid layout, if they have one and still qualify for
  // its tier (activeLayout re-checks their earned tier + resolves blocks).
  const pageLayout = activeLayout(profile, posts);
  const activeTabDyn = {
    borderBottomColor: tabAccent,
    shadowColor: tabAccent, shadowOpacity: 0.3, shadowRadius: 2.5, shadowOffset: { width: 0, height: 1 }, elevation: 1,
  };

  function dataForTab(key: string) {
    switch (key) {
      case 'music': return posts.filter((p: any) => p.type === 'audio');
      case 'videos': return posts.filter((p: any) => p.type === 'video');
      case 'reposts': return reposts;
      // The GRID, and only the grid, honours hide_from_grid. A song hidden here
      // is still public, still linkable, still on the Music tab — it has just
      // given up its square so the grid can stay visual.
      default: return posts.filter((p: any) => !p.hide_from_grid); // posts
    }
  }

  // Posts tab ordering: float live-spotlighted posts to the TOP (newest-first
  // among them), everyone else newest-first. Expired spotlights drop out of
  // spotlightIds → revert to default. Skipped if the user runs a custom page
  // layout — then their own arrangement wins.
  function orderPostsForGrid(data: any[]) {
    if (pageLayout) return data;
    return [...data].sort((a, b) => {
      const sa = spotlightIds.has(a.id) ? 1 : 0;
      const sb = spotlightIds.has(b.id) ? 1 : 0;
      if (sa !== sb) return sb - sa;
      return String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''));
    });
  }

  function renderPlaylists() {
    if (publicPlaylists.length === 0) {
      return (
        <View style={styles.emptyGrid}>
          <Ionicons name="albums-outline" size={40} color={colors.textTertiary} />
          <Text style={styles.emptyGridText}>{t('profile.noPlaylists')}</Text>
        </View>
      );
    }
    return (
      <View style={styles.plGrid}>
        {publicPlaylists.map((pl: any) => (
          <TouchableOpacity key={pl.id} style={styles.plCard} activeOpacity={0.8} onPress={() => router.push(`/playlist/${pl.id}`)}>
            {pl.cover ? (
              <Image source={{ uri: pl.cover }} style={styles.plCover} />
            ) : (
              <LinearGradient colors={['#1C0E06', '#120A04']} style={styles.plCover}>
                <Ionicons name="musical-notes" size={26} color={colors.primary} />
              </LinearGradient>
            )}
            <Text style={styles.plName} numberOfLines={1}>{pl.name}</Text>
            <View style={styles.plMetaRow}>
              <Ionicons name="headset" size={11} color={colors.textTertiary} />
              <Text style={styles.plMeta}>{countLabel('listen', pl.play_count ?? 0)}</Text>
            </View>
          </TouchableOpacity>
        ))}
      </View>
    );
  }

  // Music tab: scrollable spotify-style sound cards, newest first — not the
  // picture-thumbnail grid. The main Posts grid still renders audio as thumbnails.
  // Albums sit ABOVE the tracks, as a shelf rather than a list. They are the
  // artist's own framing of this same music, so they read as the headline and
  // the tracks below as the full catalogue — and a horizontal rail says
  // "there may be more of these" without spending vertical space on saying it.
  function renderAlbumShelf() {
    if (albums.length === 0) return null;
    return (
      <View style={styles.albumShelf}>
        <Text style={styles.albumShelfLabel}>{t('album.shelf')}</Text>
        {/* Stands the page responder down for the length of a touch, so a flick
            along the albums scrolls the shelf instead of changing tab — but only
            while there are enough albums to scroll. A shelf that fits leaves its
            empty space (and its cards) to the page swipe. */}
        <GuardedRail
          contentContainerStyle={styles.albumShelfRow}
          alwaysBounceHorizontal={false}
          onGuardStart={() => { hRailTouchRef.current = true; }}
          onGuardEnd={() => { hRailTouchRef.current = false; }}
        >
          {albums.map((a) => {
            const cover = albumCover(a);
            return (
              <TouchableOpacity key={a.id} style={styles.albumCard} onPress={() => router.push(`/album/${a.id}`)} activeOpacity={0.85}>
                {cover ? (
                  <Image source={{ uri: cover }} style={styles.albumCardCover} contentFit="cover" cachePolicy="memory-disk" />
                ) : (
                  <View style={[styles.albumCardCover, styles.albumCardCoverEmpty]}>
                    <Ionicons name="disc" size={26} color={colors.textTertiary} />
                  </View>
                )}
                <Text style={styles.albumCardTitle} numberOfLines={1}>{a.title}</Text>
                <Text style={styles.albumCardMeta} numberOfLines={1}>{countLabel('track', a.track_count ?? 0)}</Text>
              </TouchableOpacity>
            );
          })}
        </GuardedRail>
      </View>
    );
  }

  // Opening a pick: a song plays and raises the player, an album opens its
  // screen. Shared by both profiles through FeaturedRotator's onPress.
  function openFeatured(item: FeaturedItem) {
    if (item.kind === 'album') { router.push(`/album/${item.id}`); return; }
    if (!item.uri) return;
    playQueue([{ id: item.id, uri: item.uri, caption: item.title, artist: profile?.display_name ?? '', cover: item.cover }], 0);
    expand();
  }

  function renderMusicList(data: any[]) {
    // A song that belongs to an album is shown IN that album and not again
    // below it — which is what makes "Singles" mean something rather than being
    // a heading over the same songs a second time.
    const inAlbum = new Set<string>();
    albums.forEach((a) => (a.tracks ?? []).forEach((tr) => inAlbum.add(tr.post_id)));
    const featured = resolveFeatured((profile as any)?.music_featured, data, albums);
    // Live-spotlighted tracks float to the TOP (newest-first among them), the
    // rest most-recent → least-recent.
    const singles = data.filter((p: any) => !inAlbum.has(p.id)).sort((a: any, b: any) => {
      const sa = spotlightIds.has(a.id) ? 1 : 0;
      const sb = spotlightIds.has(b.id) ? 1 : 0;
      if (sa !== sb) return sb - sa;
      return String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''));
    });

    if (albums.length === 0 && singles.length === 0 && featured.length === 0) {
      return (
        <View style={styles.emptyGrid}>
          <Ionicons name="musical-notes-outline" size={40} color={colors.textTertiary} />
          <Text style={styles.emptyGridText}>{t('profile.noMusic')}</Text>
        </View>
      );
    }
    const queue = singles.map((t: any) => ({
      id: t.id, uri: t.media_url, caption: t.caption,
      artist: t.profiles?.display_name ?? profile?.display_name ?? '', cover: t.cover_url,
    }));
    const deepSongId = Array.isArray(songParam) ? songParam[0] : songParam;
    const deepAlbum = deepSongId ? albums.find((a) => (a.tracks ?? []).some((tr: any) => tr.post_id === deepSongId)) : undefined;
    const deepTrack = deepSongId && !deepAlbum ? data.find((p: any) => p.id === deepSongId) : undefined;
    const deepQueue = deepTrack
      ? [{ id: deepTrack.id, uri: deepTrack.media_url, caption: deepTrack.caption, artist: deepTrack.profiles?.display_name ?? profile?.display_name ?? '', cover: deepTrack.cover_url }]
      : [];
    return (
      <View style={styles.musicList}>
        {/* Arrived from a DJ-edit's "original artist" credit → surface that track at the top,
            highlighted and ready to play (or its album when it belongs to one). */}
        {(deepTrack || deepAlbum) && (
          <View style={styles.deepWrap}>
            <Text style={styles.deepLabel}>Original track</Text>
            {deepTrack ? (
              <View style={styles.deepHighlight}>
                <TrackRow
                  hidePlayButton
                  caption={deepTrack.caption}
                  artist={deepTrack.profiles?.display_name ?? profile?.display_name ?? ''}
                  username={deepTrack.profiles?.username ?? profile?.username ?? ''}
                  duration={deepTrack.duration_seconds}
                  streams={deepTrack.stream_count ?? 0}
                  cover={deepTrack.cover_url}
                  badgeProfile={profile}
                  badgeOwnerId={id}
                  spotlighted={spotlightIds.has(deepTrack.id)}
                  isPlaying={playingId === deepTrack.id}
                  trackId={deepTrack.id}
                  onPlay={() => playQueue(deepQueue, 0)}
                  onCoverPress={() => { playQueue(deepQueue, 0); expand(); }}
                />
              </View>
            ) : deepAlbum ? (
              <TouchableOpacity style={[styles.deepHighlight, styles.deepAlbumRow]} activeOpacity={0.85} onPress={() => router.push(`/album/${deepAlbum.id}`)}>
                {albumCover(deepAlbum) ? (
                  <Image source={{ uri: albumCover(deepAlbum)! }} style={styles.deepAlbumCover} contentFit="cover" cachePolicy="memory-disk" />
                ) : (
                  <View style={[styles.deepAlbumCover, styles.deepAlbumCoverEmpty]}><Ionicons name="albums" size={20} color={colors.textTertiary} /></View>
                )}
                <View style={{ flex: 1 }}>
                  <Text style={styles.deepAlbumTitle} numberOfLines={1}>{deepAlbum.title}</Text>
                  <Text style={styles.deepAlbumMeta} numberOfLines={1}>{countLabel('track', deepAlbum.track_count ?? 0)}</Text>
                </View>
                <Ionicons name="chevron-forward" size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            ) : null}
          </View>
        )}
        {featured.length > 0 && (
          <View style={styles.featuredWrap}>
            <Text style={styles.sectionLabel}>{t('featured.shelf')}</Text>
            <FeaturedRotator items={featured} artist={profile?.display_name ?? ''} onPress={openFeatured} />
          </View>
        )}
        {renderAlbumShelf()}
        {/* The heading only appears when there are albums ABOVE it to be single
            in contrast to. On a profile with no albums every song is a single
            and saying so is noise. */}
        {singles.length > 0 && albums.length > 0 && (
          <Text style={styles.sectionLabel}>{t('music.singles')}</Text>
        )}
        {singles.map((track: any, i: number) => (
          <TrackRow
            hidePlayButton
            key={track.id}
            caption={track.caption}
            artist={track.profiles?.display_name ?? profile?.display_name ?? ''}
            username={track.profiles?.username ?? profile?.username ?? ''}
            duration={track.duration_seconds}
            streams={track.stream_count ?? 0}
            cover={track.cover_url}
            badgeProfile={profile}
            badgeOwnerId={id}
            spotlighted={spotlightIds.has(track.id)}
            isPlaying={playingId === track.id}
            trackId={track.id}
            onPlay={() => playQueue(queue, i)}
            onCoverPress={() => { playQueue(queue, i); expand(); }}
          />
        ))}
      </View>
    );
  }

  // Open an image post, or a reel, expanding out of the tapped cell (shared by
  // the normal grid and the custom layout blocks).
  //
  // A SLIDESHOW goes to reels here, the same as it does from the home feed:
  // tapping the same content in two places should not land in two different
  // viewers. (Reels itself still rarely SERVES slideshows — see the damping in
  // lib/feedScorer — but arriving at one deliberately is a different thing.)
  function openVisual(post: any, node?: any) {
    const immersive = post.type === 'video' || isSlideshow(post.type);
    const pathname = immersive ? '/reel/[id]' : '/post/[id]';
    const seed = JSON.stringify(post);
    const go = () => {
      if (node?.measureInWindow) {
        node.measureInWindow((x: number, y: number, width: number, height: number) =>
          router.push({ pathname, params: { id: post.id, post: seed, src: JSON.stringify({ x, y, width, height }) } }));
      } else {
        router.push({ pathname, params: { id: post.id, post: seed } });
      }
    };
    // The reel viewer is an immersive full-screen player with no docked
    // mini-player, so it can't run inside a listen session — confirm the
    // Listen-mode exit first (a no-op prompt-wise when Listen mode is off).
    // Slideshows go through it too now that they land there. Image posts keep
    // the side-chip mini-player and coexist fine, so they open straight away.
    if (immersive) confirmLeaveListen(go);
    else go();
  }

  // ── The grid pages: Posts, Videos, Reposts ──────────────────────────────────
  // FlashLists since 1.0.4 (components/ProfileGridTile): only the rows near the
  // screen exist. What is not a square — the custom page layout on Posts, the
  // films shelf on Videos — is the list's first ROW, spanning all three columns.
  // Not ListHeaderComponent: FlashList v2 + Fabric detaches a header natively
  // when it scrolls out and re-attaches it wrong (Home's stories tray — see
  // feedData in app/(tabs)/index.tsx). Rows are recycled, never detached.

  // A grid page's squares, and whether they sit inset under a films shelf.
  //
  // Posts: the custom feature layout (when active) takes its posts and the grid
  // gets the leftovers; otherwise the whole grid, ordered.
  //
  // Videos: split the way the Music tab splits albums from singles. A film is a
  // horizontal video over 9 minutes (lib/tv isFilm — the same predicate Laybell
  // TV ranks its shelf with, so a video cannot be a film in one place and a clip
  // in another). They are the long things somebody sits down for; mixing them
  // into the same grid as a 20-second clip loses both.
  function gridPageData(key: string): { data: any[]; inset: boolean } {
    if (key === 'posts') {
      const data = dataForTab('posts');
      if (!pageLayout) return { data: orderPostsForGrid(data), inset: false };
      const used = usedPostIds(pageLayout.blocks);
      return { data: data.filter((p: any) => !used.has(p.id)), inset: false };
    }
    if (key === 'videos') {
      const all = dataForTab('videos');
      if (!all.some((p: any) => isFilm(p))) return { data: all, inset: false };
      return { data: all.filter((p: any) => !isFilm(p)), inset: true };
    }
    return { data: dataForTab(key), inset: false };
  }

  // The page's full-width first row, or null. On Videos the labels appear ONLY
  // when both kinds exist: a lone "FILMS" heading over the whole tab is a
  // category padded to look fuller than it is, which is the one thing the films
  // catalogue was explicitly built not to do.
  function renderGridHeader(key: string) {
    if (key === 'posts' && pageLayout) {
      return (
        <ProfileLayoutGrid
          layout={pageLayout}
          posts={posts}
          ownerTier={rawTier(profile)}
          spotlightIds={spotlightIds}
          playingId={playingId}
          artistName={profile?.display_name}
          // Pause the looping hero when this sub-tab is hidden or the profile is
          // off-screen — a detached VideoView that plays to its end stalls black.
          active={activeTab === 'posts' && isFocused}
          onOpenVisual={openVisual}
          onPlaySongs={(queue, idx) => playQueue(queue, idx)}
        />
      );
    }
    if (key === 'videos') {
      const all = dataForTab('videos');
      const films = all.filter((p: any) => isFilm(p));
      if (films.length === 0) return null;
      const hasClips = films.length < all.length;
      return (
        <View style={styles.videosTab}>
          {hasClips && <Text style={[styles.sectionLabel, styles.videosLabel]}>{t('profile.sectionFilms')}</Text>}
          {renderFilmShelf(films)}
          {hasClips && <Text style={[styles.sectionLabel, styles.videosLabel, styles.sectionLabelStacked]}>{t('profile.sectionVideos')}</Text>}
        </View>
      );
    }
    return null;
  }

  function renderGridEmpty(key: string) {
    return (
      <View style={styles.emptyGrid}>
        <Ionicons name="images-outline" size={40} color={colors.textTertiary} />
        <Text style={styles.emptyGridText}>{t(`profile.empty.${key}`)}</Text>
      </View>
    );
  }

  // The grid's tap, hoisted so the films shelf opens a film exactly the way the
  // grid opens a video — measured rect and all, so the shared-element expand is
  // the same motion from either shelf.
  function openFromGrid(post: any, data: any[]) {
    if (isAudioPost(post.type)) {
      const songs = data.filter((s: any) => isAudioPost(s.type));
      const idx = songs.findIndex((s: any) => s.id === post.id);
      playQueue(
        songs.map((s: any) => ({ id: s.id, uri: s.media_url, caption: s.caption, artist: s.profiles?.display_name ?? profile?.display_name ?? '', cover: s.cover_url })),
        Math.max(0, idx),
      );
      return;
    }
    const node = gridRefs.current[post.id];
    const immersive = post.type === 'video' || isSlideshow(post.type);
    const pathname = immersive ? '/reel/[id]' : '/post/[id]';
    const seed = JSON.stringify(post);
    if (node?.measureInWindow) {
      node.measureInWindow((x: number, y: number, width: number, height: number) =>
        router.push({ pathname, params: { id: post.id, post: seed, src: JSON.stringify({ x, y, width, height }) } }));
    } else {
      router.push({ pathname, params: { id: post.id, post: seed } });
    }
  }

  // Films as 16:9 POSTERS, the shape Laybell TV uses — a film is a thing you
  // pick by its title and its runtime, and a square thumbnail in a three-up grid
  // shows neither. Two per row, so the frame is big enough to read.
  function renderFilmShelf(films: any[]) {
    return (
      <View style={styles.filmGrid}>
        {films.map((post: any) => (
          <TouchableOpacity
            key={post.id}
            ref={(n) => { if (n) gridRefs.current[post.id] = n; }}
            style={styles.filmTile}
            activeOpacity={0.9}
            accessibilityRole="button"
            accessibilityLabel={filmName(post)}
            onLongPress={undefined}
            onPress={() => openFromGrid(post, films)}
          >
            <VideoThumb thumbnailUrl={post.thumbnail_url} mediaUrl={post.media_url} style={styles.filmThumb} />
            <View style={styles.filmRuntime}>
              <Text style={styles.filmRuntimeText}>{fmtRuntime(post.duration_seconds)}</Text>
            </View>
            {/* The title sits ON the poster under a scrim rather than beneath it:
                a caption line under every tile turns a shelf of posters into a
                list with pictures. */}
            <LinearGradient colors={['transparent', 'rgba(0,0,0,0.88)']} style={styles.filmOverlay}>
              <Text style={styles.filmName} numberOfLines={1}>{filmName(post)}</Text>
            </LinearGradient>
          </TouchableOpacity>
        ))}
      </View>
    );
  }

  function renderGridPage(key: string, refreshControl: ReactElement<RefreshControlProps>) {
    const { data, inset } = gridPageData(key);
    const header = renderGridHeader(key);
    const rows = header ? [GRID_HEADER, ...data] : data;
    const first = header ? 1 : 0;
    const geo = inset ? GRID_INSET : GRID_BLEED;
    return (
      <AnimatedFlashList
        data={rows}
        numColumns={3}
        keyExtractor={gridKey}
        getItemType={gridItemType}
        overrideItemLayout={spanGridHeader}
        renderItem={({ item, index }: { item: any; index: number }) => (item.__header ? header : (
          <ProfileGridTile
            post={item}
            tabKey={key}
            col={(index - first) % 3}
            geo={geo}
            spotlighted={spotlightIds.has(item.id)}
            onPress={onGridPress}
          />
        ))}
        // Only a page with nothing at all: under a custom layout or a films
        // shelf, that first row is the content.
        ListEmptyComponent={renderGridEmpty(key)}
        contentContainerStyle={[styles.pageContent, { paddingTop: overlayH }]}
        showsVerticalScrollIndicator={false}
        ref={setTabRef(key)}
        onScroll={onScrollForTab(key)}
        scrollEventThrottle={16}
        refreshControl={refreshControl}
        // Behave like the ScrollView this replaced: nothing anchors when the
        // first row or the posts above the screen change.
        maintainVisibleContentPosition={{ disabled: true }}
      />
    );
  }

  gridPressRef.current = (post, tabKey, node) => {
    if (post.type === 'audio') {
      const songs = gridPageData(tabKey).data.filter((s: any) => s.type === 'audio');
      const idx = songs.findIndex((s: any) => s.id === post.id);
      playQueue(
        songs.map((s: any) => ({ id: s.id, uri: s.media_url, caption: s.caption, artist: s.profiles?.display_name ?? profile?.display_name ?? '', cover: s.cover_url })),
        Math.max(0, idx),
      );
    } else {
      // Same path as the layout blocks — openVisual measures the square for the
      // expand animation AND gates reels behind the Listen-mode exit confirmation.
      openVisual(post, node);
    }
  };

  return (
    // The sub-tabs are a native PagerView now (it owns horizontal swipes), so the
    // root no longer carries the fling stepper — the two would fight over the same
    // gesture. Back is the top-bar button (right-swipe-to-go-back is dropped here;
    // PagerView can't swipe past the first page).
    <View style={styles.container}>
      {/* No native back-swipe — the root fling responder + the back button
          handle going back, so nothing competes with the sub-tab swipes. */}
      <Stack.Screen options={{ gestureEnabled: false }} />

      {/* Back */}
      <View style={styles.topBar}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.back')} style={styles.backBtn} onPress={() => router.back()}>
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.usernameHeader}>@{profile?.username}</Text>
        {!isOwnProfile ? (
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.moreOptions')}
            style={styles.backBtn}
            onPress={() => showOptions({
              isOwn: false,
              authorId: id as string,
              authorName: profile?.username,
              onBlocked: () => router.back(),
            })}
          >
            <Ionicons name="ellipsis-horizontal" size={22} color={colors.textSecondary} />
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => setQrVisible(true)}
            accessibilityRole="button"
            accessibilityLabel={t('qr.a11y')}
          >
            <Ionicons name="qr-code-outline" size={22} color={colors.textSecondary} />
          </TouchableOpacity>
        )}
      </View>

      {isOwnProfile && !!profile?.id && (
        <ProfileQRModal
          visible={qrVisible}
          onClose={() => setQrVisible(false)}
          userId={profile.id}
          username={profile.username}
          displayName={profile.display_name}
          avatarUrl={profile.avatar_url}
        />
      )}

      {/* The profile card + tab strip scroll away together as the active feed
          scrolls (useScrollAwayHeader) — one absolute layer, clipped by the body
          wrapper's overflow:hidden at the nav bar. */}
      <View style={styles.body}>
      <GestureDetector gesture={headerPan}>
      <Reanimated.View onLayout={onOverlayLayout} style={[styles.headerOverlay, headerStyle]} pointerEvents="box-none">
      {/* Banner — tinted by the owner's chosen profile theme (gated by their tier) */}
      <LinearGradient colors={bannerColors} style={styles.banner}>
        <View style={styles.avatarWrap}>
          <StoryAvatar
            userId={profile?.id ?? id}
            showPresence
            avatarUrl={profile?.avatar_url}
            name={profile?.display_name}
            size={88}
            badgeRing={specialRingTier(ownerTier) ? ringColors : undefined}
            // With an active story, tapping opens it (StoryAvatar's default).
            // Otherwise tap expands the profile picture as a large circle — only
            // when there's a real avatar (a placeholder initial isn't worth
            // expanding).
            onPressProfile={profile?.avatar_url ? () => openAvatarViewer(profile.avatar_url!) : undefined}
          />
        </View>

        <View style={styles.statsRow}>
          {[
            { label: t('profile.tab.posts'), val: stats.posts, onPress: undefined },
            { label: t('profile.followers'), val: stats.followers, onPress: () => router.push(`/followers/${id}`) },
            { label: t('profile.following'), val: stats.following, onPress: () => router.push(`/following/${id}`) },
          ].map(({ label, val, onPress }) => (
            <TouchableOpacity key={label} style={styles.statItem} onPress={onPress} disabled={!onPress}>
              <Text style={styles.statNumber}>{val}</Text>
              <Text style={styles.statLabel}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </LinearGradient>

      {/* Info — name/bio/link on the left; for a visitor the highlights tuck in
          beside them, so the top reads fuller and shorter, not a tall empty column. */}
      <View style={styles.infoSection}>
        <View style={styles.infoRow}>
          <View style={styles.infoMain}>
            <View style={styles.nameRow}>
              <Text style={styles.displayName}>{profile?.display_name}</Text>
              <BadgeEmblem profile={profile} size={17} />
            </View>
            {profile?.title ? <Text style={styles.titleText} numberOfLines={2}>{profile.title}</Text> : null}
            {profile?.bio
              ? <TranslatableText text={profile.bio} style={styles.bio} />
              : <Text style={styles.bioEmpty}>{t('profile.noBio')}</Text>
            }
            {profile?.link ? (
              <TouchableOpacity style={styles.linkRow} onPress={() => linkGuard.open(profile.link!, { context: 'bio' })}>
                <Ionicons name="link-outline" size={14} color={colors.text} />
                <Text style={styles.linkText} numberOfLines={1}>{displayUrl(profile.link)}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {!isOwnProfile && id ? (
            <View style={styles.infoHighlights}>
              <StorybookShelf userId={String(id)} isOwn={false} compact />
            </View>
          ) : null}
        </View>
      </View>

      {/* Your own profile keeps the full-width highlights shelf (with the New bubble). */}
      {isOwnProfile && id ? <StorybookShelf userId={String(id)} isOwn /> : null}

      {/* Shop (open shop) — seller picks a plain button (default) or a cover rail.
          Shown to visitors AND on the owner's own view, mirroring what visitors see. */}
      {hasShop && (
        profile?.shop_display === 'rail' ? (
          <TouchableOpacity style={styles.shopCard} onPress={() => router.push(`/shop/${id}`)} activeOpacity={0.85}>
            <View style={styles.shopCardHead}>
              <Ionicons name="storefront" size={16} color={colors.text} />
              <Text style={styles.shopCardTitle}>{t('shop.title')}</Text>
              <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} style={styles.shopCardChevron} />
            </View>
            {shopPreview.length > 0 && (
              <View style={styles.shopCardRow}>
                {shopPreview.map((s) => (
                  <View key={s.id} style={styles.shopThumbWrap}>
                    {s.cover_url ? (
                      <Image source={{ uri: s.cover_url }} style={styles.shopThumb} contentFit="cover" transition={120} />
                    ) : (
                      <View style={[styles.shopThumb, styles.shopThumbEmpty]}>
                        <Ionicons name="musical-note" size={16} color={colors.textTertiary} />
                      </View>
                    )}
                  </View>
                ))}
              </View>
            )}
          </TouchableOpacity>
        ) : (
          <View style={styles.shopButtonRow}>
            <TouchableOpacity style={styles.shopButton} onPress={() => router.push(`/shop/${id}`)} activeOpacity={0.85}>
              <Ionicons name="storefront" size={17} color="#fff" />
              <Text style={styles.shopButtonText}>{t('shop.title')}</Text>
            </TouchableOpacity>
          </View>
        )
      )}

      {/* Follow / Message */}
      {!isOwnProfile && (
        <View style={styles.actionButtons}>
          <TouchableOpacity
            style={[styles.followButton, !isFollowNew && !isFollowBack && styles.followingButton, isFriend && styles.friendsButton]}
            onPress={handleFollow}
            disabled={followLoading}
            activeOpacity={0.85}
          >
            {/* The two ACTION states carry a fill; the two connected states are
                plain bordered buttons with quiet text, because there is nothing
                left to do on them. Follow-back wears the gold-led gradient — it
                is the highest-intent tap here, and it should not look like the
                stranger's button. */}
            {(isFollowNew || isFollowBack) && (
              <LinearGradient
                colors={(isFollowNew ? followStops : LISTEN_FILL) as any}
                start={{ x: 0, y: 0 }}
                end={isFollowNew ? { x: 0, y: 1 } : { x: 1, y: 1 }}
                style={StyleSheet.absoluteFill}
              />
            )}
            {followLoading
              ? <ActivityIndicator color={isFollowNew ? colors.background : colors.text} size="small" />
              : (
                <View style={styles.followBtnInner}>
                  {isFriend && <Ionicons name="people" size={15} color={colors.textSecondary} />}
                  <Text
                    style={[
                      styles.followButtonText,
                      isFollowNew ? { color: colors.background } : isFollowBack ? { color: '#fff' } : { color: colors.textSecondary },
                    ]}
                  >
                    {followLabel}
                  </Text>
                </View>
              )
            }
          </TouchableOpacity>
          <TouchableOpacity style={styles.messageButton} onPress={() => router.push(`/messages/${id}`)}>
            <Ionicons name="chatbubble-outline" size={18} color={colors.text} />
            <Text style={styles.messageButtonText}>{t('profile.message')}</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Tabs — tap or swipe to switch. The underline SLIDES with the swipe and
          the labels cross-fade their colour, both read live off pagerScrollX, so
          the bar tracks the finger rather than snapping on release. */}
      <View style={styles.tabsRow} onLayout={(e) => { const w = e.nativeEvent.layout.width; if (w > 0) setTabsRowW(w); }}>
        {orderedTabs.map((tab, i) => (
          <TouchableOpacity
            key={tab.key}
            style={styles.tab}
            activeOpacity={0.7}
            onPress={() => setActiveTab(tab.key)}
          >
            <Animated.Text
              style={[styles.tabText, {
                // Accent at this tab, fading to the quiet colour one tab away.
                color: pagerScrollX.interpolate({
                  inputRange: [i - 1, i, i + 1],
                  outputRange: [colors.textSecondary, tabAccent, colors.textSecondary],
                  extrapolate: 'clamp',
                }),
              }]}
            >
              {t(`profile.tab.${tab.key}`)}
            </Animated.Text>
          </TouchableOpacity>
        ))}
        {/* Sliding underline. Equal-width tabs → each slot is rowW / count, and the
            offset is simply the live position × slot width. */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.tabUnderline,
            {
              width: tabsRowW / Math.max(1, orderedTabs.length),
              backgroundColor: tabAccent,
              transform: [{ translateX: Animated.multiply(pagerScrollX, tabsRowW / Math.max(1, orderedTabs.length)) }],
            },
          ]}
        />
      </View>
      </Reanimated.View>
      </GestureDetector>

      {/* Sub-tab pages — ALL stay mounted at full size (offscreenPageLimit), so
          none re-paints on reveal and there is no white gap to flash. A SWIPE
          rides PagerView's own native, finger-tracked slide between the mounted
          pages; a tab TAP lands instantly (setPageWithoutAnimation in the effect
          above) — tabs are peers, so a tap shouldn't animate travel. */}
      <PagerView
        ref={pagerRef}
        style={styles.pager}
        initialPage={pagerPosRef.current}
        onPageSelected={onPageSelected}
        onPageScroll={onPageScroll}
        // The moment a drag begins, align the other tabs to the active one's
        // header offset so the neighbour slides in already matching — the pinned
        // header then holds dead still instead of hopping after the switch.
        onPageScrollStateChanged={(e) => { if (e.nativeEvent.pageScrollState === 'dragging') pinOthersTo(activeTab); }}
        offscreenPageLimit={TAB_KEYS.length}
      >
        {orderedKeys.map((key) => {
          const refresh = (
            <RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); setup().catch(() => { setLoading(false); setRefreshing(false); }); }} tintColor={tabAccent} colors={[tabAccent]} progressViewOffset={overlayH} />
          );
          return (
            <View key={key} style={styles.pagerPage} collapsable={false}>
              {key === 'playlists' || key === 'music' ? (
                <Reanimated.ScrollView
                  ref={setTabRef(key)}
                  showsVerticalScrollIndicator={false}
                  contentContainerStyle={[styles.pageContent, { paddingTop: overlayH }]}
                  onScroll={onScrollForTab(key)}
                  scrollEventThrottle={16}
                  refreshControl={refresh}
                >
                  {key === 'playlists' ? renderPlaylists() : renderMusicList(dataForTab('music'))}
                </Reanimated.ScrollView>
              ) : renderGridPage(key, refresh)}
            </View>
          );
        })}
      </PagerView>
      </View>
    </View>
  );
}

const makeStyles = (colors: ThemePalette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  // Header + pager share this clip box: the scroll-away header (absolute,
  // overlapping the pager's reserved paddingTop) is cut off cleanly at the nav bar.
  body: { flex: 1, overflow: 'hidden' },
  headerOverlay: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 2, backgroundColor: colors.background },
  dismissPage: { flex: 1, backgroundColor: colors.background, alignItems: 'center', justifyContent: 'center' },
  loadingContainer: { flex: 1, backgroundColor: colors.background, alignItems: 'center', justifyContent: 'center' },

  topBar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: SPACING.sm,
    paddingTop: SPACING.xxl + SPACING.sm,
    paddingBottom: SPACING.sm,
  },
  backBtn: { padding: SPACING.sm },
  usernameHeader: { color: colors.text, fontSize: 16, fontWeight: '700' },

  banner: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: SPACING.md, paddingVertical: SPACING.md, gap: SPACING.lg,
  },
  avatarWrap: { alignItems: 'center', justifyContent: 'center' },
  avatarRing: { width: 88, height: 88, borderRadius: RADIUS.full, padding: 3, alignItems: 'center', justifyContent: 'center' },
  avatarImage: { width: 82, height: 82, borderRadius: RADIUS.full },
  avatarPlaceholder: { width: 82, height: 82, borderRadius: RADIUS.full, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.text, fontSize: 32, fontWeight: '700' },

  // A dark translucent pill (matching the own-profile stats) so the counts and
  // labels stay crisp and readable on ANY tier banner — they used to blend into
  // the bronze/gold/default banner with no container behind them.
  statsRow: {
    flex: 1, flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.28)', borderRadius: RADIUS.lg,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', paddingVertical: SPACING.sm,
  },
  statItem: { flex: 1, alignItems: 'center', gap: 3 },
  statNumber: { color: '#FFFFFF', fontSize: 21, fontWeight: '800', letterSpacing: -0.3 },
  statLabel: { color: 'rgba(245,245,245,0.7)', fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6 },

  infoSection: { paddingHorizontal: SPACING.md, paddingTop: SPACING.sm, gap: 4 },
  infoRow: { flexDirection: 'row', alignItems: 'flex-start', gap: SPACING.md },
  infoMain: { flex: 1, minWidth: 0, gap: 4 },
  infoHighlights: { flexShrink: 0, maxWidth: 148, paddingTop: 2 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  displayName: { color: colors.text, fontSize: 16, fontWeight: '700' },
  titleText: { color: colors.text, fontSize: 13.5, fontWeight: '700' },
  bio: { color: colors.textSecondary, fontSize: 14, lineHeight: 20 },
  bioEmpty: { color: colors.textTertiary, fontSize: 14, fontStyle: 'italic' },
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  // Written from the palette rather than as literal #fff: on the light theme a
  // white link on off-white paper would vanish, so this reads white on dark and
  // near-black on light — the same contrast either way. (Same reasoning as the
  // Follow pill.)
  linkText: { color: colors.text, fontSize: 13, fontWeight: '600' },

  // Green marketplace entry, full-width above Follow/Message.
  shopButtonRow: { paddingHorizontal: SPACING.md, paddingTop: SPACING.md },
  shopButton: { backgroundColor: colors.success, borderRadius: RADIUS.md, paddingVertical: SPACING.sm + 2, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6 },
  shopButtonText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  shopCard: { marginHorizontal: SPACING.md, marginTop: SPACING.md, backgroundColor: colors.surfaceLight, borderRadius: RADIUS.md, padding: SPACING.sm + 2, gap: SPACING.sm },
  shopCardHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  shopCardTitle: { color: colors.text, fontSize: 14, fontWeight: '700' },
  shopCardChevron: { marginLeft: 'auto' },
  shopCardRow: { flexDirection: 'row', gap: SPACING.sm },
  shopThumbWrap: { flex: 1, aspectRatio: 1, borderRadius: RADIUS.sm, overflow: 'hidden', backgroundColor: colors.background },
  shopThumb: { width: '100%', height: '100%' },
  shopThumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  actionButtons: { flexDirection: 'row', paddingHorizontal: SPACING.md, paddingTop: SPACING.md, gap: SPACING.sm },
  // justifyContent, and a lineHeight on the label: with padding alone the text
  // sat a hair above centre, because a font's box carries more room under the
  // baseline than over it. overflow hidden keeps the fill inside the radius.
  followButton: {
    flex: 1, borderRadius: RADIUS.md, overflow: 'hidden',
    paddingVertical: SPACING.sm + 2,
    alignItems: 'center', justifyContent: 'center',
  },
  followingButton: { backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border },
  // Mutual: a stronger neutral edge, not a brand-tinted one — distinguished by
  // weight rather than hue, exactly as the feed pill does it.
  friendsButton: { borderColor: colors.borderStrong },
  followBtnInner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  followButtonText: { fontSize: 14, fontWeight: '700', lineHeight: 18, includeFontPadding: false },
  messageButton: { flex: 1, backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border, borderRadius: RADIUS.md, paddingVertical: SPACING.sm + 2, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6 },
  messageButtonText: { color: colors.text, fontSize: 14, fontWeight: '600' },

  tabsRow: { flexDirection: 'row', marginTop: SPACING.md, borderBottomWidth: 0.5, borderBottomColor: colors.border },
  tab: { flex: 1, paddingVertical: SPACING.sm + 2, alignItems: 'center' },
  activeTab: { borderBottomWidth: 2, borderBottomColor: colors.primary },
  // One weight for every tab (no 500→700 flip to snap mid-swipe); the accent
  // colour + sliding underline carry the active state, animated off pagerScrollX.
  tabText: { color: colors.textSecondary, fontSize: 13, fontWeight: '600' },
  activeTabText: { color: colors.text, fontWeight: '700' },
  tabUnderline: { position: 'absolute', left: 0, bottom: -0.5, height: 2, borderRadius: 1 },

  // The pager fills the body; it lays its pages out side by side and owns the
  // horizontal swipe natively. Each page is a full-size flex child (PagerView
  // sizes them to its own width), so every grid gets the same bounded box it had
  // as a flex:1 page, and offscreenPageLimit keeps them all mounted.
  pager: { flex: 1 },
  pagerPage: { flex: 1 },
  pageContent: { paddingBottom: SPACING.xxl + 60 },

  // ── Album shelf ─────────────────────────────────────────────────────────────
  // Bleeds past the list's padding on both sides so the rail runs to the screen
  // edge — a horizontal scroller that stops short of it reads as a stuck list
  // rather than one with more in it.
  // Section headings inside musicList, which already supplies the horizontal
  // padding — so this one must NOT add its own. albumShelfLabel does, because
  // the shelf bleeds past that padding to run its rail to the screen edge, and
  // reusing it here indented Singles further than every other line on the tab.
  // A second section heading needs air above it; the first sits flush under the
  // tab strip and does not.
  // Films shelf. Padded, unlike the square grid below it, which is deliberately
  // full-bleed — a poster wants a margin, a contact sheet does not.
  videosTab: { paddingTop: SPACING.sm },
  // The labels carry the page margin themselves. sectionLabel has none, because
  // on the Music tab it lives inside musicList which already supplies it; here
  // the grid under it is edge-to-edge, so without this the heading sat flush in
  // the corner. That was the "cut off" look.
  videosLabel: { paddingHorizontal: SPACING.md, marginBottom: SPACING.sm },
  filmGrid: {
    flexDirection: 'row', flexWrap: 'wrap', gap: FILM_GAP,
    paddingHorizontal: SPACING.md,
  },
  filmTile: {
    width: FILM_W, height: FILM_H, borderRadius: RADIUS.md,
    overflow: 'hidden', backgroundColor: colors.surfaceLight,
  },
  filmThumb: { width: '100%', height: '100%' },
  filmOverlay: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    paddingHorizontal: SPACING.sm, paddingTop: SPACING.lg, paddingBottom: SPACING.sm - 2,
  },
  filmName: { color: '#fff', fontSize: 13, fontWeight: '800' },
  filmRuntime: {
    position: 'absolute', top: SPACING.xs + 2, right: SPACING.xs + 2,
    backgroundColor: 'rgba(0,0,0,0.62)', borderRadius: RADIUS.sm,
    paddingHorizontal: 6, paddingVertical: 2,
  },
  filmRuntimeText: { color: '#fff', fontSize: 10.5, fontWeight: '700' },
  sectionLabelStacked: { marginTop: SPACING.lg },
  sectionLabel: {
    color: quietText(colors), fontSize: 12, fontWeight: '800',
    letterSpacing: 0.6, textTransform: 'uppercase', marginBottom: SPACING.xs,
  },
  featuredWrap: { marginBottom: SPACING.md },
  albumShelf: { marginHorizontal: -SPACING.md, marginBottom: SPACING.md },
  albumShelfLabel: {
    color: quietText(colors), fontSize: 12, fontWeight: '800',
    letterSpacing: 0.6, textTransform: 'uppercase',
    paddingHorizontal: SPACING.md, marginBottom: SPACING.sm,
  },
  albumShelfRow: { paddingHorizontal: SPACING.md, gap: SPACING.md },
  albumCard: { width: 124 },
  albumCardCover: { width: 124, height: 124, borderRadius: RADIUS.md, backgroundColor: colors.surfaceLight },
  albumCardCoverEmpty: { alignItems: 'center', justifyContent: 'center' },
  albumCardTitle: { color: colors.text, fontSize: 13.5, fontWeight: '700', marginTop: 7 },
  albumCardMeta: { color: quietText(colors), fontSize: 12, marginTop: 1 },

  musicList: { paddingHorizontal: SPACING.md, paddingTop: SPACING.sm, gap: SPACING.sm },
  deepWrap: { marginBottom: SPACING.sm, gap: SPACING.xs },
  deepLabel: { color: colors.primary, fontSize: 11.5, fontWeight: '800', letterSpacing: 0.6, textTransform: 'uppercase' },
  deepHighlight: { borderWidth: 2, borderColor: colors.primary, borderRadius: 16, padding: 3, backgroundColor: colors.primary + '14' },
  deepAlbumRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, padding: SPACING.sm },
  deepAlbumCover: { width: 48, height: 48, borderRadius: 8, backgroundColor: colors.surfaceLight },
  deepAlbumCoverEmpty: { alignItems: 'center', justifyContent: 'center' },
  deepAlbumTitle: { color: colors.text, fontSize: 15, fontWeight: '700' },
  deepAlbumMeta: { color: colors.textSecondary, fontSize: 12, marginTop: 2 },
  emptyGrid: { alignItems: 'center', paddingTop: SPACING.xxl, gap: SPACING.sm },
  emptyGridText: { color: colors.textTertiary, fontSize: 14 },

  // Public playlists tab — 2-up showcase cards (cover, name, listens).
  plGrid: {
    flexDirection: 'row', flexWrap: 'wrap',
    paddingHorizontal: SPACING.md, paddingTop: SPACING.md,
    columnGap: SPACING.md, rowGap: SPACING.lg,
  },
  plCard: { width: '47%' },
  plCover: {
    width: '100%', aspectRatio: 1, borderRadius: RADIUS.md,
    backgroundColor: colors.surfaceLight, alignItems: 'center', justifyContent: 'center',
    overflow: 'hidden',
  },
  plName: { color: colors.text, fontSize: 14, fontWeight: '700', marginTop: 8 },
  plMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  plMeta: { color: colors.textTertiary, fontSize: 12 },
});
