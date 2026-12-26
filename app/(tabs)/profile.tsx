import { patchPostList, subscribePostEdited, removeFromPostList, subscribePostDeleted } from '../../lib/postEdits';
import { isFilm, filmName, fmtRuntime } from '../../lib/tv';
import { useRouter, useFocusEffect } from 'expo-router';
import { useNavigation, useIsFocused } from '@react-navigation/native';
import { useAudio } from '../../contexts/AudioContext';
import { useAudioPlayer } from '../../hooks/useAudioPlayer';
import {
  View, Text, StyleSheet, TouchableOpacity,
  ScrollView, RefreshControl, PanResponder, type RefreshControlProps,
  Animated, Easing, Dimensions, Platform,
} from 'react-native';
// Content thumbnails use expo-image: memory+disk cached, so re-renders and
// remounts repaint instantly instead of flashing (RN's core Image flickers when
// list rows re-render with fresh source objects under the new architecture).
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useState, useRef, type ReactElement } from 'react';
import { FlashList } from '@shopify/flash-list';
import { orderProfileTabs, tabContent } from '../../lib/profileTabOrder';
import { supabase } from '../../lib/supabase';
import { tabTick } from '../../lib/haptics';
import { usePostOptions } from '../../contexts/PostOptionsContext';
import { useTabSwipeControl, noteTabSwipe, noteSwipeActivity } from '../../contexts/PagerContext';
import { useProfile } from '../../contexts/ProfileContext';
import { usePremium } from '../../contexts/PremiumContext';
import { type FeaturedItem, resolveFeatured } from '../../lib/musicFeatured';
import FeaturedRotator from '../../components/FeaturedRotator';
import { useStories } from '../../contexts/StoriesContext';
import StoryAvatar from '../../components/StoryAvatar';
import BadgeEmblem from '../../components/BadgeEmblem';
import StorybookShelf from '../../components/StorybookShelf';
import PageHealthMeter, { type PageHealthMeterHandle } from '../../components/PageHealthMeter';
import ProfileQRModal from '../../components/ProfileQRModal';
import AccountSwitcher from '../../components/AccountSwitcher';
import { resolveRingColors, resolveBannerColors, chosenTier, specialRingTier, rawTier } from '../../lib/badges';
import { activePublicIds, fetchFirstTrackCovers } from '../../lib/playlists';
import { type Album, albumCover, fetchAlbums } from '../../lib/albums';
import GuardedRail from '../../components/GuardedRail';
import { countLabel } from '../../lib/i18n';
import { displayUrl } from '../../lib/profileOptions';
import { useLinkGuard } from '../../contexts/LinkGuardContext';
import { activeLayout, usedPostIds } from '../../lib/pageLayout';
import ProfileLayoutGrid from '../../components/ProfileLayoutGrid';
import { isAudioPost } from '../../lib/genres';
import { isSlideshow } from '../../lib/slideshow';
import VideoThumb from '../../components/VideoThumb';
import ProfileGridTile, { gridGeometry } from '../../components/ProfileGridTile';
import TrackRow from '../../components/TrackRow';
import SpotlightButton from '../../components/SpotlightButton';
import { fetchSpotlightedPostIds } from '../../lib/spotlight';
import { SPACING, RADIUS, quietText, type ThemePalette } from '../../constants/theme';
import { useTheme, useThemedStyles } from '../../contexts/ThemeContext';
import { useTranslation } from '../../contexts/LanguageContext';
import { unseenShopActivityCount, hasOpenShop } from '../../lib/shop';
import { fetchProfileViewers } from '../../lib/profileViews';
import AsyncStorage from '@react-native-async-storage/async-storage';
import ProfileCompletion from '../../components/ProfileCompletion';
import DailyBadges from '../../components/DailyBadges';
import { profileProgress, type ProfileTaskKey } from '../../lib/profileCompletion';
import TranslatableText from '../../components/TranslatableText';
import { ProfileSkeleton } from '../../components/Skeleton';

type Profile = {
  id: string; username: string; display_name: string;
  bio: string | null; avatar_url: string | null; badge_tier: string; created_at: string;
  link?: string | null; title?: string | null; shop_display?: 'button' | 'rail' | null;
};
type Stats = { followers: number; following: number; posts: number };

// Liked/Saved deliberately have no profile tabs anymore — they live in the
// Music page's pills. Playlists showcases the user's PUBLIC playlists.
const TABS = [
  { key: 'posts', label: 'Posts', icon: 'grid-outline' },
  { key: 'music', label: 'Music', icon: 'musical-notes-outline' },
  { key: 'videos', label: 'Videos', icon: 'videocam-outline' },
  { key: 'playlists', label: 'Playlists', icon: 'albums-outline' },
  { key: 'reposts', label: 'Reposts', icon: 'repeat-outline' },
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
// The profile card is the first full-width row of every tab; an empty tab shows
// its "nothing yet" message as a full-width row under it.
const PROFILE_HEADER = { id: '__profile', __profileHeader: true };
const EMPTY_ROW = { id: '__empty', __empty: true };
const gridKey = (item: any) => item.id;
const gridItemType = (item: any) => (item.__header ? 'header' : item.__empty ? 'empty' : 'tile');
const spanGridHeader = (layout: { span?: number }, item: any) => { if (item.__profileHeader || item.__header || item.__empty) layout.span = 3; };


// Black or white, whichever reads on a given background — so a SOLID accent pill
// (light-mode active tab) stays legible whether the badge color is a light metal
// (gold/silver → dark text) or a saturated hue (→ white text).
function readableOn(hex: string): string {
  const h = hex.replace('#', '');
  if (h.length < 6) return '#FFFFFF';
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.62 ? '#16161A' : '#FFFFFF';
}

export default function ProfileScreen() {
  const { show: showOptions } = usePostOptions();
  const { profile: liveProfile } = useProfile();
  const { isPremium } = usePremium();
  const { openCamera } = useStories();
  const { colors, mode } = useTheme();
  // Inactive category tabs used textTertiary, which reads too faint on white
  // next to the badge-tinted active-tab pill. In light mode step them up to the
  // stronger secondary gray so the tab row looks balanced; dark/grey stay put.
  const inactiveTabTint = mode === 'light' ? colors.textSecondary : colors.textTertiary;
  const { t } = useTranslation();
  const linkGuard = useLinkGuard();
  const styles = useThemedStyles(makeStyles);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [stats, setStats] = useState<Stats>({ followers: 0, following: 0, posts: 0 });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [qrVisible, setQrVisible] = useState(false);
  const [switcherVisible, setSwitcherVisible] = useState(false);
  const [activeTab, setActiveTab] = useState('posts');
  const [userPosts, setUserPosts] = useState<any[]>([]);
  // An edit saved on app/edit-post shows here at once (lib/postEdits).
  useEffect(() => subscribePostEdited((id, patch) => setUserPosts((prev) => patchPostList(prev, id, patch))), []);
  // A post deleted anywhere (the feed, a viewer) drops from this grid at once.
  useEffect(() => subscribePostDeleted((id) => setUserPosts((prev) => removeFromPostList(prev, id))), []);
  // Post ids with a LIVE spotlight → a subtle sparkle on their grid thumbnail.
  const [spotlightIds, setSpotlightIds] = useState<Set<string>>(new Set());
  const [repostedPosts, setRepostedPosts] = useState<any[]>([]);
  // Active public playlists (over-limit "locked" ones stay hidden, same as in
  // public discovery), faced with their first track's cover.
  const [publicPlaylists, setPublicPlaylists] = useState<any[]>([]);
  const [albums, setAlbums] = useState<Album[]>([]);
  const router = useRouter();
  const navigation = useNavigation();
  const isFocused = useIsFocused();

  // Re-tapping the Profile tab while ALREADY on Profile pulls up the account
  // switcher (Instagram-style). The custom bar emits `tabPress` on every press —
  // including a press on the already-focused tab (app/(tabs)/_layout.tsx) — so we
  // just gate on "are we the focused route": a press arriving from another tab
  // reaches this listener before Profile is focused, so it's correctly ignored.
  useEffect(() => {
    const unsub = navigation.addListener('tabPress' as never, () => {
      if (navigation.isFocused()) setSwitcherVisible(true);
    });
    return unsub;
  }, [navigation]);
  const { playQueue, expand } = useAudio();
  const { playingId } = useAudioPlayer();

  // Unaddressed/unseen shop activity (pending sale requests, freshly delivered
  // or declined orders) → red alert dot on the Shop button, refreshed whenever
  // the profile regains focus (e.g. returning from the shop hub clears it).
  const [shopAlertCount, setShopAlertCount] = useState(0);
  // For the "complete your profile" card (components/ProfileCompletion). null =
  // not looked yet, which reads as "not done" without claiming it is done.
  const [hasShop, setHasShop] = useState<boolean | null>(null);
  // "Viewed your profile": the badge count and the most-recent viewer's face for
  // the button (both empty unless opted in).
  const [viewCount, setViewCount] = useState(0);
  const [recentViewerAvatar, setRecentViewerAvatar] = useState<string | null>(null);
  const liveId = liveProfile?.id ?? null;
  // Waved away for good, per account: somebody who will never open a shop should
  // be able to say so once instead of being asked forever. The badge stays
  // earnable either way — dismissing hides the ask, not the reward.
  const [checklistHidden, setChecklistHidden] = useState(false);
  const checklistKey = profile?.id ? `profile_checklist_hidden_v1_${profile.id}` : null;
  useEffect(() => {
    if (!checklistKey) return;
    let live = true;
    AsyncStorage.getItem(checklistKey)
      .then((v) => { if (live) setChecklistHidden(v === '1'); })
      .catch(() => {});
    return () => { live = false; };
  }, [checklistKey]);
  const dismissChecklist = useCallback(() => {
    setChecklistHidden(true);
    if (checklistKey) AsyncStorage.setItem(checklistKey, '1').catch(() => {});
  }, [checklistKey]);
  useFocusEffect(useCallback(() => {
    unseenShopActivityCount().then(setShopAlertCount).catch(() => {});
  }, []));
  // The badge counts UNSEEN viewers — those whose most-recent view lands after the
  // last time you opened the list (a local per-user marker). Opening the list stamps
  // "now" (markViewsSeen), so the number clears and only re-appears when someone new
  // views you. The button still wears the most-recent viewer's face, like TikTok.
  const viewsSeenKey = profile?.id ? `profile_views_seen_at_v1_${profile.id}` : null;
  const markViewsSeen = useCallback(() => {
    setViewCount(0);
    if (viewsSeenKey) AsyncStorage.setItem(viewsSeenKey, String(Date.now())).catch(() => {});
  }, [viewsSeenKey]);
  useFocusEffect(useCallback(() => {
    let active = true;
    (async () => {
      let seenAt = 0;
      if (viewsSeenKey) {
        try { const v = await AsyncStorage.getItem(viewsSeenKey); seenAt = v ? Number(v) : 0; } catch { /* default 0 */ }
      }
      const viewers = await fetchProfileViewers(100);
      if (!active) return;
      setRecentViewerAvatar(viewers[0]?.avatar_url ?? null);
      setViewCount(viewers.filter((v) => Date.parse(v.viewed_at) > seenAt).length);
    })().catch(() => {});
    return () => { active = false; };
  }, [viewsSeenKey]));
  // Whether a shop exists at all — one of the four tasks, and re-checked on
  // focus so opening one ticks it off when you come back.
  useFocusEffect(useCallback(() => {
    if (!liveId) return;
    hasOpenShop(liveId).then(setHasShop).catch(() => {});
  }, [liveId]));


  // Cover-rail preview, so you can see your own shop rail without a second
  // account. Covers load only when you've chosen the 'rail' display.
  const shopDisplay = profile?.shop_display ?? 'button';
  const [shopPreview, setShopPreview] = useState<{ id: string; cover_url: string | null }[]>([]);
  useEffect(() => {
    if (!liveId || shopDisplay !== 'rail' || !hasShop) { setShopPreview([]); return; }
    let active = true;
    supabase
      .from('shop_listings')
      .select('id, cover_url')
      .eq('user_id', liveId)
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(4)
      .then(({ data }) => { if (active) setShopPreview((data as { id: string; cover_url: string | null }[]) ?? []); });
    return () => { active = false; };
  }, [liveId, shopDisplay, hasShop]);

  // Per-thumbnail nodes so opening a post/reel can expand out of the tapped cell.
  const gridRefs = useRef<Record<string, any>>({});

  // Handlers for the grid squares (components/ProfileGridTile). The squares are
  // memoized, so they get functions that never change and reach the latest
  // render's code through these refs. Up here with the other hooks: below the
  // loading return, a hook would run on some renders and not on others.
  const gridPressRef = useRef<(post: any, tabKey: string, node: any) => void>(() => {});
  const onGridPress = useCallback((post: any, tabKey: string, node: any) => gridPressRef.current(post, tabKey, node), []);
  const gridLongPressRef = useRef<(post: any, tabKey: string) => void>(() => {});
  const onGridLongPress = useCallback((post: any, tabKey: string) => gridLongPressRef.current(post, tabKey), []);

  // ── Sub-tab navigation: Music-page pattern, NO pager ──────────────────────
  // One fling PanResponder on the page ROOT steps the sub-tabs (with the same
  // slide-in animation as the Music pills). Taps and vertical scrolls are
  // untouched (decisive horizontal moves only).
  //
  // EXIT (Posts → Music tab): while the Posts sub-tab is active, the OUTER tab
  // pager is enabled, so a rightward swipe is the real app-pager drag — live
  // finger tracking, drag-and-hold, exactly like swiping between main tabs.
  // The fling responder deliberately ignores rightward moves on Posts (the
  // pager owns them) and keeps owning leftward steps + both directions on the
  // other sub-tabs (pager off there, so nothing fights).
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  // Cross-tab header sync. Every sub-tab is its own native list that scrolls its
  // own copy of the profile card (so dragging the card scrolls natively). Without
  // this, switching tabs would snap the shared card to whatever offset that tab
  // was last left at — the "jumpy" swap. So we keep a ref + live scroll offset for
  // each list, measure the card's height, and on a switch pre-scroll the incoming
  // (still-invisible) list to the SAME header offset we're leaving, clamped to the
  // card height. The card stays visually put; only the content under it changes.
  const listRefs = useRef<Record<string, any>>({});
  const scrollOffsets = useRef<Record<string, number>>({});
  const cardHeightRef = useRef(0);
  // Card height as state too, so the ScrollView tabs' stable minHeight (below) can
  // react once it's measured. Measured once, then constant.
  const [cardH, setCardH] = useState(0);
  const setListOffset = (key: string, y: number) => {
    const r = listRefs.current[key];
    if (!r) return;
    if (typeof r.scrollToOffset === 'function') r.scrollToOffset({ offset: y, animated: false });
    else if (typeof r.scrollTo === 'function') r.scrollTo({ y, animated: false });
  };
  // ── Sub-tab pager: instant, clean tab switching ────────────────────────────
  // Tab changes — tap OR swipe — are a pure opacity swap: setActiveTab, and the
  // pages (all mounted, stacked, absolutely filling the body) flip opacity. NO
  // transform is ever animated, so nothing can shift or glitch the page. The
  // underline glides to the new tab and a light haptic ticks on commit; that is
  // the only motion. The PanResponder below detects a swipe only to pick the
  // neighbouring tab, then hands off to the same instant switch a tap uses.
  const tickedRef = useRef(false); // one commit haptic per gesture
  // Pre-align the incoming tab's scroll with the one we're leaving so the shared
  // card doesn't jump vertically across the swap. Positions the list while it is
  // still hidden — no flash.
  //  - card still (partly) on screen  -> same offset, card doesn't move
  //  - card already scrolled away      -> keep the incoming tab's own scroll,
  //    only collapsing it to "card just gone" (H) if it was still showing its card
  const syncIncoming = (nextKey: string) => {
    const cur = activeTabRef.current;
    if (nextKey === cur) return;
    const from = scrollOffsets.current[cur] ?? 0;
    const incoming = scrollOffsets.current[nextKey] ?? 0;
    const H = cardHeightRef.current;
    let target: number;
    if (H <= 0) target = from;
    else if (from >= H) target = incoming >= H ? incoming : H;
    else target = from;
    setListOffset(nextKey, target);
    scrollOffsets.current[nextKey] = target;
  };
  const pendingKeyRef = useRef<string | null>(null);
  // Switch tabs instantly (tap, swipe, or programmatic) — pure opacity swap.
  const switchTab = (nextKey: string) => {
    if (nextKey === activeTabRef.current) { setActiveTab(nextKey); return; }
    syncIncoming(nextKey);
    pendingKeyRef.current = nextKey;
    // A FlashList applies an imperative scroll BEFORE it paints, so a grid tab can be
    // scrolled-to-match and revealed in the same commit with the card already in place.
    // A plain ScrollView (Music / Playlists) does NOT reliably apply scrollTo in the
    // same commit it's revealed — it flashes at its old offset and the card appears to
    // shift the whole page. So for those tabs, scroll while still hidden, then reveal on
    // the NEXT frame once the offset has taken (this is the lead time a swipe already
    // gets from its grant pre-sync). Guarded so a quick follow-up tap wins.
    if (nextKey === 'music' || nextKey === 'playlists') {
      requestAnimationFrame(() => { if (pendingKeyRef.current === nextKey) setActiveTab(nextKey); });
    } else {
      setActiveTab(nextKey);
    }
  };

  // A tab with little content can't scroll its card out of the way, so the sync above
  // would have nowhere to hold the card and it would snap back on a switch. Fix: pad
  // every list with a bottom spacer tall enough that the card can ALWAYS fully scroll
  // away (content-below-the-card + spacer >= one viewport). The spacer shrinks to 0
  // once a tab has enough real content, so long tabs get no trailing empty space. It
  // defaults to a FULL viewport (fully collapsible) until a list reports its size — so
  // even a never-scrolled, nearly-empty tab can be held in sync and never snaps.
  const [viewportH, setViewportH] = useState(0);
  // Body width = how far a page travels when it slides on a swipe. Mirrored to a
  // ref so the once-built PanResponder below reads the live measured width (not a
  // 0 it captured at first render) — keeps the finger-track denominator identical
  // to the pages' translateX denominator.
  const [viewportW, setViewportW] = useState(0);
  const viewportWRef = useRef(0);
  viewportWRef.current = viewportW;
  const [footers, setFooters] = useState<Record<string, number>>({});
  const footerFor = (key: string) => footers[key] ?? viewportH;
  const handleListScroll = (key: string, e: any) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    scrollOffsets.current[key] = contentOffset.y;
    // Music/Playlists (ScrollView) size themselves with a STABLE minHeight, not a
    // recomputed footer — so there is nothing to compute here, and nothing that can
    // change content height mid-switch and snap the grid.
    if (key === 'music' || key === 'playlists') return;
    const vp = layoutMeasurement?.height || viewportH;
    if (vp > 0 && contentSize) {
      const curFooter = footerFor(key);
      const belowReal = contentSize.height - curFooter - cardHeightRef.current;
      const need = Math.max(0, vp - belowReal);
      if (Math.abs(curFooter - need) > 1) setFooters((f) => ({ ...f, [key]: need }));
    }
  };

  const setTabSwipe = useTabSwipeControl();
  // True while a fling gesture owns the touch — the activeTab effect below must
  // NOT re-enable the pager mid-gesture (stepping INTO Posts would let it grab
  // the rest of the same touch); release/terminate restore it instead.
  const gestureActiveRef = useRef(false);
  // OWNER DECISION (Android): like Music's pill stepper, the profile sub-tab
  // fling stepper is iOS-only — on Android its PanResponder loses to the
  // grids' native interception often enough to feel broken, and the armed
  // state also turns the outer pager off. Android keeps the pager on for every
  // sub-tab (main-tab swipes always work) and sub-tabs are navigated by taps.
  useFocusEffect(useCallback(() => {
    setTabSwipe(Platform.OS === 'android' || activeTabRef.current === 'posts');
    return () => setTabSwipe(true); // leaving Profile — other tabs manage their own
  }, [setTabSwipe]));
  useEffect(() => {
    if (!gestureActiveRef.current) setTabSwipe(Platform.OS === 'android' || activeTab === 'posts');
  }, [activeTab, setTabSwipe]);

  // Sub-tab ORDER follows what this profile actually has: Posts pinned first,
  // the rest ranked by content (see lib/profileTabOrder). Derived from rows
  // already loaded — no extra queries. The PAGES below are deliberately NOT
  // reordered: inactive ones are display:none so they occupy no layout, which
  // makes their DOM order invisible; reordering them would churn mounted
  // grids for zero visual gain.
  const orderedKeys = useMemo(() => orderProfileTabs(
    TAB_KEYS,
    {
      music: tabContent(userPosts.filter((p: any) => p.type === 'audio')),
      videos: tabContent(userPosts.filter((p: any) => p.type === 'video')),
      reposts: tabContent(repostedPosts),
      playlists: tabContent(publicPlaylists),
    },
    userPosts.length > 0,
    // Same rule as the visited profile: a showcase with nothing in it is a
    // labelled dead end. Neither tab creates anything — playlists are made and
    // managed on the Music tab — so losing an empty one strands nobody.
    ['playlists', 'reposts'],
  ), [userPosts, repostedPosts, publicPlaylists]);
  // The gesture handler is created once and reads refs, so the order it steps
  // through has to be a ref too.
  const orderedKeysRef = useRef(orderedKeys);
  orderedKeysRef.current = orderedKeys;
  const orderedTabs = useMemo(
    () => orderedKeys.map((k) => TABS.find((tb) => tb.key === k)).filter(Boolean) as typeof TABS,
    [orderedKeys],
  );
  // A tab can now VANISH under the owner — un-reposting the last repost, or
  // making their only public playlist private, both while standing on that very
  // tab. Left pointing at a key no longer in the strip, activeTab selects
  // nothing and the page renders blank with no tab lit.
  useEffect(() => {
    if (!orderedKeys.includes(activeTab)) setActiveTab('posts');
  }, [orderedKeys, activeTab]);
  // Measured rather than counted: whether the pills fit depends on the language
  // as much as the number of them ("Playlists" is "Wiedergabelisten" in German),
  // so counting tabs would be right in English and wrong everywhere else.
  const [tabsViewportW, setTabsViewportW] = useState(0);
  const [tabsContentW, setTabsContentW] = useState(0);
  const tabsFit = tabsViewportW > 0 && tabsContentW > 0 && tabsContentW <= tabsViewportW;

  // Active-tab underline that GLIDES to the tapped/stepped tab, instead of the
  // pill snapping between them. It's driven (not finger-linked): this profile is
  // woven into the app's main-tab swipe, so it can't host a sub-tab pager the way
  // a pushed profile can — the underline eases on each switch instead. Tabs are
  // variable width (icon + label, and the row scrolls when five don't fit), so we
  // measure each tab's box and ease the underline's x + width to the active one.
  // The underline lives inside the scrolling row, so it tracks in content space
  // and needs no scroll-offset maths.
  const tabLayouts = useRef<Record<string, { x: number; w: number }>>({});
  const underlineX = useRef(new Animated.Value(0)).current;
  const underlineW = useRef(new Animated.Value(0)).current;
  const onTabLayout = (key: string) => (e: any) => {
    const { x, width } = e.nativeEvent.layout;
    tabLayouts.current[key] = { x, w: width };
    // Snap on first measure and on any reflow (tab set / fit change) so it starts
    // and stays correct; a user switch animates via the effect below.
    if (key === activeTab) { underlineX.setValue(x); underlineW.setValue(width); }
  };
  // Glide the underline to a tab's measured box (taps, settle landings, external
  // switches). Non-native (it's x + width), but it's a tiny bar so JS is fine.
  const animateUnderlineTo = (key: string) => {
    const L = tabLayouts.current[key];
    if (!L) return; // not measured yet — onTabLayout snaps it when it lands
    Animated.parallel([
      Animated.timing(underlineX, { toValue: L.x, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
      Animated.timing(underlineW, { toValue: L.w, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
    ]).start();
  };
  useEffect(() => {
    animateUnderlineTo(activeTab); // glide to the new tab on every switch
  }, [activeTab]);

  // Sub-tab content lives in ONE native list at a time, and the profile card is
  // that list's HEADER (FlashList ListHeaderComponent / ScrollView first child).
  // So a drag anywhere on the card is the list's OWN native scroll — as smooth as
  // the home feed, real momentum, no faked gesture (the old pinned-overlay layer
  // could not be natively scrolled, which is what felt jumpy). Only the active tab
  // is mounted; StorybookShelf seeds from a module cache, so switching paints the
  // card instantly. Switching a sub-tab swaps the list (an instant swap — the old
  // side-slide is gone, since a per-list card can't slide without scrambling). The
  // card's user-info block still declares itself out of the horizontal sub-tab
  // gesture (hRailTouchRef), so a side-swipe there does nothing.

  // While a finger is on ANY horizontal rail inside the page — the tabs pill
  // row, the albums shelf — the page responder stands down so the rail scrolls
  // instead of stepping the sub-tab. Only while the rail can scroll
  // (components/GuardedRail): a row that fits — three pills, a couple of albums —
  // must not dead-zone the page's swipes.
  //
  // This is the same-axis problem: a horizontal scroller inside a horizontal
  // gesture owner. Crossed axes sort themselves out; same-axis competitors never
  // do, and no threshold separates them because the two gestures ARE the same
  // gesture. The only fix is for one to declare itself out, which is what this
  // ref does. It started life guarding the tabs row alone and is named for the
  // category now, because the albums shelf was the second rail and will not be
  // the last: any future horizontal rail wires the same three handlers.
  //
  // Set on touch start, cleared on end AND cancel. Cancel is the load-bearing
  // one: when a rail loses the touch to something else it gets a cancel, not an
  // end, and clearing on end alone would leave the flag stuck true and silently
  // kill sub-tab swiping for the rest of the screen's life. A root-level reset
  // would make that unwedgeable, but React Native has no capture-phase touch
  // handler (onTouchStartCapture is a DOM prop and does not typecheck here), and
  // routing it through onStartShouldSetPanResponderCapture would depend on
  // responder capture running before a child's onTouchStart - true in the
  // classic event plugin order, not something worth betting the gesture on
  // under Fabric without a device to prove it. This is the same set/clear the
  // tabs row has shipped with.
  const hRailTouchRef = useRef(false);
  const pageHealthRef = useRef<PageHealthMeterHandle>(null);
  const pageSwipePan = useRef(PanResponder.create({
    // Forgiving dominance bar (1.25×) so slightly diagonal side-swipes register.
    // On Posts, rightward moves are left to the OUTER pager (the live exit
    // drag) — claiming them here would kill its finger tracking.
    onMoveShouldSetPanResponder: (_e, g) => {
      // Any horizontal-leaning drag over this screen — even one too small or too
      // diagonal to claim below — arms the swipe-tap grace, so a track row the finger
      // slides across or lifts on won't fire as a tap and play a song. iOS only; a rail
      // already owns its own touches (hRailTouchRef).
      if (Platform.OS !== 'android' && !hRailTouchRef.current && Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy)) {
        noteSwipeActivity();
      }
      return Platform.OS !== 'android' && // Android: stepper never claims — pager owns swipes, sub-tabs are taps
        !hRailTouchRef.current &&
        !(activeTabRef.current === 'posts' && g.dx > 0) &&
        Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.25;
    },
    // A LEFTWARD step claimed on Posts must shut the outer pager off for the
    // rest of the gesture (same in-touch toggle the Music rails use), so it
    // can't also start dragging; restored when the gesture ends.
    onPanResponderGrant: () => {
      gestureActiveRef.current = true;
      tickedRef.current = false;
      // Pre-align both neighbours so whichever tab we land on, its card is already
      // where the current one is — no vertical jump on the swap.
      const keys = orderedKeysRef.current;
      const i = Math.max(0, keys.indexOf(activeTabRef.current));
      if (keys[i - 1]) syncIncoming(keys[i - 1]);
      if (keys[i + 1]) syncIncoming(keys[i + 1]);
      // Arm the app-wide swipe-tap guard (same one the main pager uses): a sub-tab
      // swipe gliding over a TrackRow — or the finger lifting on the row it slid to —
      // must NOT register as a tap and start playing that song. guardPress() in those
      // rows swallows presses while this is armed and for a short grace after it ends.
      noteTabSwipe(true);
      if (activeTabRef.current === 'posts') setTabSwipe(false);
    },
    // Once claimed, never surrender mid-gesture — a child stealing the responder
    // meant the release handler never ran and the swipe silently vanished.
    onPanResponderTerminationRequest: () => false,
    // No per-frame work: the switch happens on release. A decisive drag (a flick,
    // or a quarter-viewport) moves exactly one tab — left to the next, right to the
    // previous — then hands off to the same instant switch a tap uses.
    onPanResponderRelease: (_e, g) => {
      gestureActiveRef.current = false;
      const W = viewportWRef.current || Dimensions.get('window').width;
      const keys = orderedKeysRef.current;
      const curIdx = Math.max(0, keys.indexOf(activeTabRef.current));
      let dir = 0;
      if (Math.abs(g.vx) > 0.3) dir = g.vx < 0 ? 1 : -1;
      else if (Math.abs(g.dx) > W * 0.25) dir = g.dx < 0 ? 1 : -1;
      const targetKey = dir !== 0 ? keys[curIdx + dir] : undefined;
      // Ends the swipe-tap guard (keeps a short grace so the finger-up doesn't land
      // as a tap on the row underneath).
      noteTabSwipe(false);
      if (targetKey) {
        if (!tickedRef.current) { tabTick(); tickedRef.current = true; }
        switchTab(targetKey);
      }
      // Restore the outer-pager handoff for whatever tab we ended on.
      setTabSwipe((targetKey ?? activeTabRef.current) === 'posts');
    },
    onPanResponderTerminate: () => {
      gestureActiveRef.current = false;
      noteTabSwipe(false);
      setTabSwipe(activeTabRef.current === 'posts');
    },
  })).current;

  // Refetch on focus so a post reposted elsewhere shows up in the Reposts tab.
  useFocusEffect(useCallback(() => { fetchProfile().catch(() => { setLoading(false); setRefreshing(false); }); }, []));

  async function fetchProfile() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;

    const [profileRes, followersRes, followingRes, postsCountRes, postsRes, repostsRes, playlistsRes] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', user.id).single(),
      supabase.from('follows').select('*', { count: 'exact', head: true }).eq('following_id', user.id),
      supabase.from('follows').select('*', { count: 'exact', head: true }).eq('follower_id', user.id),
      // Exclude archived posts so the count matches the grid (which filters them too).
      supabase.from('posts').select('*', { count: 'exact', head: true }).eq('user_id', user.id).is('archived_at', null).is('publish_at', null),
      supabase.from('posts').select('*').eq('user_id', user.id).eq('is_public', true).is('publish_at', null).order('created_at', { ascending: false }),
      supabase.from('reposts').select('posts(*, profiles!posts_user_id_fkey(display_name))').eq('user_id', user.id).order('created_at', { ascending: false }).limit(100),
      supabase.from('playlists').select('*').eq('user_id', user.id).eq('is_public', true).order('play_count', { ascending: false }),
    ]);

    if (profileRes.data) setProfile(profileRes.data);
    setStats({ followers: followersRes.count || 0, following: followingRes.count || 0, posts: postsCountRes.count || 0 });
    // Archived posts (archived_at set) are hidden from the grid but kept in the
    // Archive screen. archived_at is absent pre-migration → harmless no-op.
    if (postsRes.data) {
      const visible = postsRes.data.filter((p: any) => !p.archived_at);
      setUserPosts(visible);
      // Flag which of these are currently spotlighted (one batched query).
      fetchSpotlightedPostIds(visible.map((p: any) => p.id)).then(setSpotlightIds);
    }
    // Albums, same as the visited profile draws them — the point of this tab is
    // to be what a visitor sees. Swallowed failure: on a database without
    // albums.sql the shelf is simply absent rather than taking the profile down.
    if (user?.id) fetchAlbums(user.id).then(setAlbums).catch(() => setAlbums([]));
    // `reposts` may not be migrated yet — degrade to an empty tab if so. Never an
    // archived post (the database hides others'; this, any of your own).
    setRepostedPosts((repostsRes.data ?? []).map((r: any) => r.posts).filter((p: any) => p && !p.archived_at));
    // Public playlists tab: only the ones holding an active badge slot, faced
    // with their first track's cover. Degrades to empty pre-migration.
    try {
      const pls = playlistsRes.data ?? [];
      const active = activePublicIds(pls as any, rawTier(profileRes.data));
      const shown = pls.filter((p: any) => active.has(p.id));
      const covers = await fetchFirstTrackCovers(shown.map((p: any) => p.id));
      setPublicPlaylists(shown.map((p: any) => ({ ...p, cover: covers[p.id] ?? null })));
    } catch { setPublicPlaylists([]); }
    setLoading(false);
    setRefreshing(false);
  }

  if (loading) {
    return <View style={[styles.loadingContainer, { justifyContent: 'flex-start' }]}><ProfileSkeleton /></View>;
  }

  // Prefer the global ProfileContext copy (live tier + avatar, kept in sync after
  // edits / badge changes); fall back to this screen's own fetch on first paint.
  const badgeProfile = liveProfile ?? profile;
  const myTier = chosenTier(badgeProfile);
  const ringColors = resolveRingColors(badgeProfile, myTier);
  const bannerColors = resolveBannerColors(myTier, colors.background);
  const avatarUrl = liveProfile?.avatar_url ?? profile?.avatar_url;
  // Active sub-tab pill + glow take the user's emblem-theme color (orange default
  // when they have no badge). Visible on public profiles too (owner's tier).
  const tabAccent = myTier ? ringColors[0] : colors.primary;
  // The custom Posts-grid layout, if the user has one AND still qualifies for its
  // tier (activeLayout re-checks earned tier + resolves blocks against live posts).
  const pageLayout = activeLayout(badgeProfile, userPosts);
  // Light mode: a SOLID accent pill so the active tab clearly separates from the
  // white background (a faint tint let light/metallic badge colors blend in).
  // Dark/grey keep the softer tinted pill (they already read fine).
  const solidActive = mode === 'light';
  const activeTabDyn = solidActive
    ? {
        backgroundColor: tabAccent, borderColor: tabAccent,
        shadowColor: tabAccent, shadowOpacity: 0.32, shadowRadius: 4, shadowOffset: { width: 0, height: 1 }, elevation: 3,
      }
    : {
        backgroundColor: tabAccent + '1F', borderColor: tabAccent + '4D',
        shadowColor: tabAccent, shadowOpacity: 0.28, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 2,
      };
  // On the solid pill, text/icon flip to black/white for contrast; otherwise the
  // accent color on the tinted pill (unchanged).
  const activeContent = solidActive ? readableOn(tabAccent) : tabAccent;

  function dataForTab(key: string) {
    switch (key) {
      case 'music': return userPosts.filter(p => p.type === 'audio');
      case 'videos': return userPosts.filter(p => p.type === 'video');
      case 'reposts': return repostedPosts;
      // The GRID, and only the grid, honours hide_from_grid — the whole point is
      // that the post is still there on its own tab. This is also why the owner
      // sees it hidden here too: the tab is meant to be what a visitor sees, and
      // a preview that quietly shows more than the public gets is not one.
      default: return userPosts.filter(p => !p.hide_from_grid); // posts
    }
  }
  // Hiding is offered only while a picture is left to fill the grid. Slideshows
  // count — they are pictures — and archived posts do not, since they are
  // already off the profile.
  const hasGridPicture = userPosts.some((p: any) => p.type === 'image' || isSlideshow(p.type));
  // A post PLACED IN THE TEMPLATE cannot be hidden from the grid. The template
  // is an arrangement of specific posts into specific slots; hiding one would
  // punch a hole in a layout its owner built deliberately, and the fix for that
  // ("why is my page broken?") is nowhere near the menu that caused it. Taking
  // it out of the template first is the honest order of operations.
  //
  // A PLAIN computation, not useMemo. Everything from here down runs after the
  // `if (loading) return <ProfileSkeleton/>` above, so a hook placed here is
  // called on loaded renders and skipped on loading ones — "rendered more hooks
  // than during the previous render", which is exactly what it did. pageLayout
  // and hasGridPicture beside it are plain for the same reason, and this costs
  // one loop over a handful of layout blocks.
  const layoutUsedIds = pageLayout ? usedPostIds(pageLayout.blocks) : new Set<string>();
  const canHide = (postId: string) => hasGridPicture && !layoutUsedIds.has(postId);

  // Posts tab ordering: float live-spotlighted posts to the TOP (newest-first
  // among them), everyone else newest-first. When a spotlight expires the post
  // drops out of spotlightIds → it returns to default placement. Skipped entirely
  // if the user runs a custom page layout — then their own arrangement wins.
  function orderPostsForGrid(data: any[]) {
    if (pageLayout) return data;
    return [...data].sort((a, b) => {
      const sa = spotlightIds.has(a.id) ? 1 : 0;
      const sb = spotlightIds.has(b.id) ? 1 : 0;
      if (sa !== sb) return sb - sa;
      return String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''));
    });
  }

  // Public playlists as showcase cards: cover art, name, listen count.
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

  // Music tab: a scrollable list of "sound cards" (spotify-style TrackRows),
  // newest at the top — NOT the picture-thumbnail grid the other tabs use. The
  // main Posts grid still shows audio posts as thumbnails (renderGrid, default).
  // Deliberately a copy of the visited profile's shelf, down to the sizes. This
  // tab exists so the owner can see what a visitor sees; a shelf that is subtly
  // different here would be showing them something nobody else gets.
  function renderAlbumShelf() {
    if (albums.length === 0) return null;
    return (
      <View style={styles.albumShelf}>
        <Text style={styles.albumShelfLabel}>{t('album.shelf')}</Text>
        {/* Same stand-down as the tabs row: without it, flicking along the
            albums also steps to the next sub-tab, because the page responder
            and this shelf are competing for the identical gesture. Only while
            the shelf can scroll, though — one that fits leaves its empty space
            to the page swipe. */}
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
  // screen. The rotator itself is shared with the visited profile.
  function openFeatured(item: FeaturedItem) {
    if (item.kind === 'album') { router.push(`/album/${item.id}`); return; }
    if (!item.uri) return;
    playQueue([{ id: item.id, uri: item.uri, caption: item.title, artist: profile?.display_name ?? '', cover: item.cover }], 0);
    expand();
  }

  function renderFeatured(list: FeaturedItem[], onEdit?: () => void) {
    if (list.length === 0 && !onEdit) return null;
    return (
      <View style={styles.featuredWrap}>
        <View style={styles.shelfHead}>
          <Text style={styles.sectionLabel}>{t('featured.shelf')}</Text>
          {!!onEdit && (
            <TouchableOpacity onPress={onEdit} hitSlop={8}>
              <Text style={styles.shelfAction}>{list.length ? t('common.edit') : t('featured.choose')}</Text>
            </TouchableOpacity>
          )}
        </View>
        <FeaturedRotator items={list} artist={profile?.display_name ?? ''} onPress={openFeatured} />
      </View>
    );
  }

  function renderMusicList(data: any[]) {
    // A song that belongs to an album is shown IN that album and not again in
    // the list below it. The albums shelf is not a summary of the music — it is
    // where that music now lives, which is what makes "Singles" underneath mean
    // something rather than being a heading over the same songs again.
    const inAlbum = new Set<string>();
    albums.forEach((a) => (a.tracks ?? []).forEach((tr) => inAlbum.add(tr.post_id)));
    const featured = resolveFeatured((profile as any)?.music_featured, data, albums);
    // Live-spotlighted tracks float to the top (newest-first among them), the
    // rest most-recent → least-recent.
    const singles = data.filter((p) => !inAlbum.has(p.id)).sort((a, b) => {
      const sa = spotlightIds.has(a.id) ? 1 : 0;
      const sb = spotlightIds.has(b.id) ? 1 : 0;
      if (sa !== sb) return sb - sa;
      return String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''));
    });
    const canFeature = isPremium && data.length > 0;

    // Empty only when there is genuinely nothing — an album with every song
    // archived out of it still counts as something to show.
    if (albums.length === 0 && singles.length === 0 && featured.length === 0) {
      return (
        <View>
          {canFeature && <View style={styles.musicList}>{renderFeatured([], () => router.push('/music-featured'))}</View>}
          <View style={styles.emptyGrid}>
            <Ionicons name="musical-notes-outline" size={40} color={colors.textTertiary} />
            <Text style={styles.emptyGridText}>{t('profile.noMusic')}</Text>
          </View>
        </View>
      );
    }

    const queue = singles.map((t) => ({
      id: t.id, uri: t.media_url, caption: t.caption,
      artist: t.profiles?.display_name ?? profile?.display_name ?? '', cover: t.cover_url,
    }));
    return (
      <View style={styles.musicList}>
        {/* Featured, then albums, then singles — the same order a visitor gets.
            The only owner-only thing here is the small Edit beside the Featured
            label, which sits inside that section rather than above everything so
            the public-looking part of the tab stays contiguous. */}
        {renderFeatured(featured, canFeature ? () => router.push('/music-featured') : undefined)}
        {renderAlbumShelf()}
        {singles.length > 0 && albums.length > 0 && (
          <Text style={styles.sectionLabel}>{t('music.singles')}</Text>
        )}
        {singles.map((track, i) => (
          <TrackRow
            hidePlayButton
            key={track.id}
            caption={track.caption}
            artist={track.profiles?.display_name ?? profile?.display_name ?? ''}
            username={track.profiles?.username ?? profile?.username ?? ''}
            duration={track.duration_seconds}
            streams={track.stream_count ?? 0}
            cover={track.cover_url}
            badgeProfile={badgeProfile}
            badgeOwnerId={profile?.id}
            spotlighted={spotlightIds.has(track.id)}
            isPlaying={playingId === track.id}
            trackId={track.id}
            onPlay={() => playQueue(queue, i)}
            onCoverPress={() => { playQueue(queue, i); expand(); }}
            onOptions={() => showOptions({
              postId: track.id,
              isOwn: true,
              mediaType: track.type,
              // Reachable from HERE as well as the grid, and that matters: once
              // a song is hidden the grid is exactly where it no longer is, so
              // the Music tab has to be the way back.
              hideFromGrid: !!track.hide_from_grid,
              canHideFromGrid: canHide(track.id),
              onGridVisibilityChanged: (hidden) => setUserPosts(prev =>
                prev.map(p => (p.id === track.id ? { ...p, hide_from_grid: hidden } : p))),
              onEdit: () => router.push(`/edit-post/${track.id}`),
              onDeleted: () => {
                setUserPosts(prev => prev.filter(p => p.id !== track.id));
                setStats(prev => ({ ...prev, posts: Math.max(0, prev.posts - 1) }));
              },
              onArchived: () => {
                setUserPosts(prev => prev.filter(p => p.id !== track.id));
                setStats(prev => ({ ...prev, posts: Math.max(0, prev.posts - 1) }));
              },
            })}
          />
        ))}
      </View>
    );
  }

  // Open an image post, or a reel, expanding out of the tapped cell (shared by
  // the normal grid and the custom layout blocks).
  //
  // A SLIDESHOW goes to reels here, the same as it does from the home feed and
  // from another user's profile: tapping the same content in three places
  // should not land in three different viewers. (No Listen-mode confirm on this
  // screen — unlike the visited-profile copy, it never had one.)
  function openVisual(post: any, node?: any) {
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

  // Where each unfinished task gets done. The composer is a TAB, not a route —
  // the same navigate the sub-tab stepper uses to reach Music.
  function openProfileTask(key: ProfileTaskKey) {
    switch (key) {
      case 'avatar':
      case 'bio': router.push('/edit-profile'); return;
      case 'post': (navigation as any).navigate('post'); return;
      // The shop page is where a shop is opened (app/shop/index.tsx), so the
      // task and the Shop button lead to the same place.
      case 'shop': router.push('/shop?tab=mine'); return;
      default: return;
    }
  }

  // Own-post options sheet (edit / delete / archive) — used by long-press in both
  // the normal grid and the custom layout blocks.
  function showPostOptions(post: any) {
    showOptions({
      postId: post.id,
      isOwn: true,
      mediaType: post.type,
      aspect: post.aspect_ratio,
      caption: post.caption,
      thumbnail: post.thumbnail_url,
      hideFromGrid: !!post.hide_from_grid,
      canHideFromGrid: canHide(post.id),
      // Written through the local list rather than refetched: the post is only
      // leaving one grid, and reloading the whole profile to move one square
      // would lose the scroll position it was tapped from.
      onGridVisibilityChanged: (hidden) => setUserPosts(prev =>
        prev.map(p => (p.id === post.id ? { ...p, hide_from_grid: hidden } : p))),
      onEdit: () => router.push(`/edit-post/${post.id}`),
      onDeleted: () => { setUserPosts(prev => prev.filter(p => p.id !== post.id)); setStats(prev => ({ ...prev, posts: Math.max(0, prev.posts - 1) })); },
      onArchived: () => { setUserPosts(prev => prev.filter(p => p.id !== post.id)); setStats(prev => ({ ...prev, posts: Math.max(0, prev.posts - 1) })); },
    });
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
    // The completion rail rides the POSTS grid's first row rather than the
    // page's fixed header: everything above the pager costs its pixels on every
    // screen, forever, and this rail was squeezing the very grid it points at.
    // Here it scrolls away with the content and comes back when you scroll up.
    // Asked here, not inside the component: an element that renders null is
    // still an element, and the grid would carry an invisible first row for it.
    const facts = { avatarUrl, bio: profile?.bio, posts: stats.posts, hasShop };
    const setupComplete = profileProgress(facts).complete;
    const showChecklist = key === 'posts' && !checklistHidden && !setupComplete;
    const checklist = showChecklist ? (
      <ProfileCompletion
        facts={facts}
        onTask={openProfileTask}
        onDismiss={dismissChecklist}
        // Two things own horizontal swipes on this screen and BOTH have to stand
        // down while the row is being dragged: the page's own fling responder
        // (hRailTouchRef, as the other rails do) and — because this row lives on
        // Posts, where it is enabled — the tab navigator's swipe.
        onGuardStart={() => { hRailTouchRef.current = true; setTabSwipe(false); }}
        onGuardEnd={() => {
          hRailTouchRef.current = false;
          setTabSwipe(Platform.OS === 'android' || activeTabRef.current === 'posts');
        }}
      />
    ) : null;
    // Setup done → the setup checklist gives way to the "Daily badges" TODO. The two
    // are mutually exclusive (one needs !complete, the other complete), so at most one
    // card sits atop the Posts grid.
    const dailyCard = key === 'posts' && setupComplete ? (
      <DailyBadges onSeeAll={() => router.push('/badges')} />
    ) : null;
    const topCard = checklist ?? dailyCard;
    if (key === 'posts' && pageLayout) {
      const layout = (
        <ProfileLayoutGrid
          layout={pageLayout}
          posts={userPosts}
          ownerTier={rawTier(badgeProfile)}
          spotlightIds={spotlightIds}
          playingId={playingId}
          artistName={profile?.display_name}
          // Pause the looping hero when this sub-tab is hidden or the profile is
          // off-screen — a detached VideoView that plays to its end stalls black.
          active={activeTab === 'posts' && isFocused}
          onOpenVisual={openVisual}
          onPlaySongs={(queue, idx) => playQueue(queue, idx)}
          onLongPressPost={showPostOptions}
        />
      );
      return <>{topCard}{layout}</>;
    }
    if (topCard) return topCard;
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
        <Ionicons
          name={key === 'reposts' ? 'repeat-outline' : 'images-outline'}
          size={40}
          color={colors.textTertiary}
        />
        <Text style={styles.emptyGridText}>
          {t(`profile.empty.${key}`)}
        </Text>
      </View>
    );
  }

  // The grid's tap, hoisted so the films shelf opens a film exactly the way the
  // grid opens a video — measured rect and all, so the shared-element expand is
  // the same motion from either shelf.
  function openFromGrid(post: any, data: any[], tile?: any) {
    if (isAudioPost(post.type)) {
      const songs = data.filter((s: any) => isAudioPost(s.type));
      const idx = songs.findIndex((s: any) => s.id === post.id);
      playQueue(
        songs.map((s: any) => ({ id: s.id, uri: s.media_url, caption: s.caption, artist: s.profiles?.display_name ?? profile?.display_name ?? '', cover: s.cover_url })),
        Math.max(0, idx),
      );
      return;
    }
    const node = tile ?? gridRefs.current[post.id];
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
    // Empty message only when there's genuinely nothing — not when a films shelf
    // or checklist header is the content (mirrors the old ListEmptyComponent).
    // The profile card is no longer row-0 (it's the pinned overlay now); the grid
    // just reserves its height with paddingTop so the first tiles clear it.
    const rows = [...(header ? [GRID_HEADER] : []), ...(data.length ? data : header ? [] : [EMPTY_ROW])];
    const first = header ? 1 : 0;
    const geo = inset ? GRID_INSET : GRID_BLEED;
    return (
      <FlashList
        ref={(r) => { listRefs.current[key] = r; }}
        onScroll={(e) => handleListScroll(key, e)}
        scrollEventThrottle={16}
        ListFooterComponent={<View style={{ height: footerFor(key) }} />}
        data={rows}
        numColumns={3}
        keyExtractor={gridKey}
        getItemType={gridItemType}
        overrideItemLayout={spanGridHeader}
        renderItem={({ item, index }: { item: any; index: number }) => (item.__header ? header : item.__empty ? renderGridEmpty(key) : (
          <ProfileGridTile
            post={item}
            tabKey={key}
            col={(index - first) % 3}
            geo={geo}
            spotlighted={spotlightIds.has(item.id)}
            onPress={onGridPress}
            onLongPress={onGridLongPress}
          />
        ))}
        ListHeaderComponent={renderProfileHeader()}
        contentContainerStyle={styles.pageContent}
        showsVerticalScrollIndicator={false}
        refreshControl={refreshControl}
        // Behave like the ScrollView this replaced: nothing anchors when the
        // first row or the posts above the screen change.
        maintainVisibleContentPosition={{ disabled: true }}
      />
    );
  }

  gridPressRef.current = (post, tabKey, node) => openFromGrid(post, gridPageData(tabKey).data, node);
  // Your own content (Posts / Videos): edit, delete, archive. A repost: remove it.
  gridLongPressRef.current = (post, tabKey) => {
    if (tabKey !== 'reposts') { showPostOptions(post); return; }
    showOptions({
      postId: post.id,
      isOwn: false,
      onRepostChanged: (reposted) => {
        if (!reposted) setRepostedPosts(prev => prev.filter(p => p.id !== post.id));
      },
    });
  };

  // The whole profile card (banner -> tab strip) is rendered as the FIRST row of
  // every tab's scroll list, so it scrolls with the grid on the NATIVE thread —
  // drag the card or the grid, same smooth scroll, and the buttons still tap. It
  // used to be an absolute scroll-away overlay, which could not be dragged to scroll.
  const renderProfileHeader = () => (
    <View
      style={styles.profileCard}
      onLayout={(e) => {
        const h = e.nativeEvent.layout.height;
        cardHeightRef.current = h;
        if (Math.abs(h - cardH) > 1) setCardH(h);
      }}
    >
      {/* The user-info block (banner → bio → buttons: everything ABOVE the tab
          strip) declares itself OUT of the horizontal sub-tab gesture, exactly as
          the rails do — a side-swipe on the user's info must do nothing, never
          switch tabs (it was throwing the UI off). Set on touch start, cleared on
          end AND cancel (cancel is load-bearing). Only touches hRailTouchRef;
          vertical drag-to-scroll (headerPan) and taps are untouched. The tab strip
          + grid stay swipeable — they live OUTSIDE this wrapper. */}
      <View
        onTouchStart={() => { hRailTouchRef.current = true; }}
        onTouchEnd={() => { hRailTouchRef.current = false; }}
        onTouchCancel={() => { hRailTouchRef.current = false; }}
      >
      {/* Banner — tinted by the user's chosen profile theme (gated by tier) */}
      <LinearGradient colors={bannerColors} style={styles.banner}>
        <View style={styles.avatarWrap}>
          <StoryAvatar
            userId={profile?.id}
            avatarUrl={avatarUrl}
            name={profile?.display_name}
            size={88}
            badgeRing={specialRingTier(myTier) ? ringColors : undefined}
            onPressProfile={() => router.push('/edit-profile')}
            showAdd
            addColors={myTier ? ringColors : undefined}
            onPressAdd={openCamera}
          />
        </View>
        <View style={styles.statsRow}>
          {[
            { label: t('profile.tab.posts'), val: stats.posts, onPress: undefined },
            { label: t('profile.followers'), val: stats.followers, onPress: () => router.push(`/followers/${profile?.id}`) },
            { label: t('profile.following'), val: stats.following, onPress: () => router.push(`/following/${profile?.id}`) },
          ].map(({ label, val, onPress }) => (
            <TouchableOpacity key={label} style={styles.statItem} onPress={onPress} disabled={!onPress}>
              <Text style={styles.statNumber}>{val}</Text>
              <Text style={styles.statLabel}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </LinearGradient>

      {/* Name + bio — with the Spotlight shortcut on the right */}
      <View style={styles.infoSection}>
        <View style={styles.infoRow}>
          <View style={styles.infoLeft}>
            <View style={styles.nameRow}>
              <Text style={styles.displayName}>{profile?.display_name}</Text>
              {myTier ? (
                <BadgeEmblem profile={badgeProfile} size={17} />
              ) : (
                // No badge chosen (Default theme) → a tappable outline placeholder that
                // only YOU see (visitors see nothing), linking to the Badges page.
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.add')}
                  style={styles.badgeOutline}
                  activeOpacity={0.7}
                  hitSlop={8}
                  onPress={() => router.push('/badges')}
                >
                  <Ionicons name="add" size={12} color={colors.textTertiary} />
                </TouchableOpacity>
              )}
            </View>
            {profile?.title ? <Text style={styles.titleText} numberOfLines={2}>{profile.title}</Text> : null}
            {profile?.bio
              ? <TranslatableText text={profile.bio} style={styles.bio} />
              : <Text style={styles.bioEmpty}>{t('profile.noBio')}</Text>
            }
            {badgeProfile?.link ? (
              <TouchableOpacity style={styles.linkRow} onPress={() => linkGuard.open(badgeProfile.link!, { context: 'bio' })}>
                <Ionicons name="link-outline" size={14} color={colors.text} />
                <Text style={styles.linkText} numberOfLines={1}>{displayUrl(badgeProfile.link)}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          <View style={styles.sideBtns}>
            <TouchableOpacity
              style={styles.shopBtn}
              activeOpacity={0.8}
              // With pending activity the tap lands straight on the Orders tab
              // (the thing the red dot is about); otherwise My Shop as usual.
              onPress={() => router.push(shopAlertCount > 0 ? '/shop?tab=orders' : '/shop?tab=mine')}
            >
              {/* Word only. On your OWN profile this sits beside Spotlight in a
                  row of word buttons, so a lone glyph made it the odd one out.
                  Someone else's profile keeps its storefront icon — there the
                  button has to announce that this person HAS a shop, rather than
                  just label a place you already know is yours. */}
              <Text style={styles.shopBtnText}>{t('shop.title')}</Text>
              {/* Unaddressed/unseen shop activity (new sale request, delivered
                  file, declined offer) — same red alert treatment as the
                  notification/message bells, anchored top-left per design. */}
              {shopAlertCount > 0 && (
                <View style={styles.shopAlertDot}>
                  <Text style={styles.shopAlertText}>{shopAlertCount > 9 ? '9+' : shopAlertCount}</Text>
                </View>
              )}
            </TouchableOpacity>
            {/* Galaxy-purple pill with a twinkling star field, matching the
                Spotlight card in Settings — see components/SpotlightButton. */}
            <SpotlightButton label="Spotlight" onPress={() => router.push('/spotlight')} />
          </View>
        </View>
      </View>

      {/* Storybooks — your highlight shelf, just under the bio */}
      {profile?.id ? <StorybookShelf userId={profile.id} isOwn /> : null}

      {/* Cover rail — a preview of how your shop shows to visitors, when you've
          chosen the rail display. The word button above stays (it's your manage
          entry, with the orders dot); this is the visitor-facing look. */}
      {hasShop && shopDisplay === 'rail' && (
        <TouchableOpacity style={styles.shopCard} onPress={() => router.push('/shop?tab=mine')} activeOpacity={0.85}>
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
      )}

      {/* Action buttons */}
      <View style={styles.actionButtons}>
        <TouchableOpacity style={styles.editButton} onPress={() => router.push('/edit-profile')}>
          <Text style={styles.editButtonText}>{t('profile.editProfile')}</Text>
        </TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.people')} style={styles.secondaryButton} onPress={() => router.push('/friends')}>
          <Ionicons name="people-outline" size={18} color={colors.text} />
        </TouchableOpacity>
      </View>

      {/* Tabs — tap to switch; swiping ON this row scrolls the pills
          (traversal) rather than stepping the sub-tab.

          The pills SHARE the row whenever they fit in it, so three of them span
          the same width five did. This strip was drawn for five and filled the
          screen; now that empty showcases are dropped it can be three, and both
          of the obvious answers look broken — left-aligned leaves a third of the
          screen blank beside them, centred leaves a sixth on either side.

          Conditional on fitting, because five tabs genuinely do overflow a phone
          and an overflowing row has to stay scrollable and start at its first
          item. It settles rather than oscillating: the pills cannot shrink, so a
          row too wide for the viewport still measures too wide and keeps
          scrolling. */}
      </View>
      <GuardedRail
        style={styles.tabsScroll}
        onLayout={(e) => setTabsViewportW(e.nativeEvent.layout.width)}
        onContentSizeChange={(w) => setTabsContentW(w)}
        contentContainerStyle={tabsFit ? styles.tabsContentFit : undefined}
        alwaysBounceHorizontal={false}
        onGuardStart={() => { hRailTouchRef.current = true; }}
        onGuardEnd={() => { hRailTouchRef.current = false; }}
      >
        <View style={[styles.tabsRow, tabsFit && styles.tabsRowFit]}>
          {orderedTabs.map((tab) => (
            <TouchableOpacity
              key={tab.key}
              style={[styles.tab, tabsFit && styles.tabFit]}
              onPress={() => switchTab(tab.key)}
              onLayout={onTabLayout(tab.key)}
            >
              <Ionicons
                name={activeTab === tab.key ? tab.icon.replace('-outline', '') as any : tab.icon as any}
                size={16}
                color={activeTab === tab.key ? tabAccent : inactiveTabTint}
              />
              <Text style={[
                styles.tabText,
                activeTab === tab.key ? { color: tabAccent, fontWeight: '700' } : { color: inactiveTabTint },
              ]}>
                {t(`profile.tab.${tab.key}`)}
              </Text>
            </TouchableOpacity>
          ))}
          {/* Gliding underline — eased to the active tab's measured box. */}
          <Animated.View
            pointerEvents="none"
            style={[styles.tabUnderline, { backgroundColor: tabAccent, width: underlineW, transform: [{ translateX: underlineX }] }]}
          />
        </View>
      </GuardedRail>
    </View>
  );

  return (
    // pageSwipePan lives on the ROOT: flings anywhere — header, grid, empty
    // space — step the sub-tabs; a right-fling on Posts exits to Music.
    <View style={styles.container} {...pageSwipePan.panHandlers} onTouchStart={() => pageHealthRef.current?.collapse()}>
      <View style={styles.headerBar}>
        {/* Tap the username → Instagram-style account switcher (switch between
            signed-in accounts, or add/log into another). */}
        <TouchableOpacity
          style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 1 }}
          onPress={() => setSwitcherVisible(true)}
          hitSlop={8}
          disabled={!profile?.id}
          accessibilityRole="button"
          accessibilityLabel={t('accounts.title')}
        >
          <Text style={styles.usernameHeader} numberOfLines={1}>@{profile?.username}</Text>
          <Ionicons name="chevron-down" size={18} color={colors.textSecondary} style={{ marginTop: 2 }} />
        </TouchableOpacity>
        <View style={styles.headerActions}>
          <TouchableOpacity
            onPress={() => { markViewsSeen(); router.push('/profile-viewers'); }}
            style={styles.settingsBtn}
            accessibilityRole="button"
            accessibilityLabel={t('profileViews.title')}
          >
            {recentViewerAvatar ? (
              <Image source={{ uri: recentViewerAvatar }} style={styles.viewAvatar} contentFit="cover" cachePolicy="memory-disk" transition={0} />
            ) : (
              <Ionicons name="eye-outline" size={23} color={colors.textSecondary} />
            )}
            {viewCount > 0 && (
              <View style={styles.viewBadge}>
                <Text style={styles.viewBadgeText}>{viewCount > 99 ? '99+' : viewCount}</Text>
              </View>
            )}
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setQrVisible(true)}
            style={styles.settingsBtn}
            accessibilityRole="button"
            accessibilityLabel={t('qr.a11y')}
            disabled={!profile?.id}
          >
            <Ionicons name="qr-code-outline" size={22} color={colors.textSecondary} />
          </TouchableOpacity>
          {/* Money at a glance: the Wallet (earnings + cash out) is one tap from
              your own profile, not buried in Settings. Credits live one tap deeper,
              from inside the Wallet. */}
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('wallet.title')} onPress={() => router.push('/wallet')} style={styles.settingsBtn}>
            <Ionicons name="wallet-outline" size={22} color={colors.textSecondary} />
          </TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.settings')} onPress={() => router.push('/settings')} style={styles.settingsBtn}>
            <Ionicons name="settings-outline" size={22} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>
      </View>

      {!!profile?.id && (
        <ProfileQRModal
          visible={qrVisible}
          onClose={() => setQrVisible(false)}
          userId={profile.id}
          username={profile.username}
          displayName={profile.display_name}
          avatarUrl={avatarUrl}
        />
      )}

      <AccountSwitcher
        visible={switcherVisible}
        onClose={() => setSwitcherVisible(false)}
        currentUserId={profile?.id ?? ''}
        currentUsername={profile?.username}
        currentDisplayName={profile?.display_name}
        currentAvatar={avatarUrl ?? null}
      />

      {/* Every sub-tab is its own native list, and each list's HEADER is the profile
          card — so dragging the card is that list's own native scroll (home-feed
          smooth, real momentum). All tabs stay MOUNTED and stacked; switching just
          flips which is visible, so a sub-tab change is an instant, glitch-free swap
          with nothing to rebuild (remounting on each switch is what felt jumpy). Each
          list keeps its own scroll position. Safe to mount the card per tab because
          StorybookShelf is built for it (module-cache seed + once-per-session guard).
          pageSwipePan (root) steps the sub-tabs; the card's user-info block opts out
          of it via hRailTouchRef, so a side-swipe there does nothing. */}
      <View
        style={styles.body}
        onLayout={(e) => {
          const { height: h, width: w } = e.nativeEvent.layout;
          if (h > 0 && Math.abs(h - viewportH) > 1) setViewportH(h);
          if (w > 0 && Math.abs(w - viewportW) > 1) setViewportW(w);
        }}
      >
        {orderedKeys.map((key) => {
          const isActive = key === activeTab;
          const refresh = (
            <RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); fetchProfile().catch(() => { setLoading(false); setRefreshing(false); }); }} tintColor={tabAccent} colors={[tabAccent]} />
          );
          // Pure opacity swap: all pages stacked and absolutely filling the body,
          // the active one opaque, the rest transparent and untouchable. No
          // transform, ever — so switching tabs can't shift or glitch the page.
          return (
            <View
              key={key}
              style={[StyleSheet.absoluteFill, { opacity: isActive ? 1 : 0 }]}
              pointerEvents={isActive ? 'auto' : 'none'}
            >
              {key === 'playlists' || key === 'music' ? (
                <ScrollView
                  ref={(r) => { listRefs.current[key] = r; }}
                  onScroll={(e) => handleListScroll(key, e)}
                  scrollEventThrottle={16}
                  showsVerticalScrollIndicator={false}
                  // STABLE content size: at least one viewport past the card, so the
                  // card can always scroll fully away (sync targets up to its height)
                  // no matter how little is on the tab — and it NEVER changes on
                  // scroll, so switching in can't resize the content and snap the grid.
                  contentContainerStyle={[
                    styles.pageContent,
                    viewportH > 0 ? { minHeight: viewportH + cardH + 24 } : null,
                  ]}
                  refreshControl={refresh}
                >
                  {renderProfileHeader()}
                  {key === 'playlists' ? renderPlaylists() : renderMusicList(dataForTab('music'))}
                </ScrollView>
              ) : renderGridPage(key, refresh)}
            </View>
          );
        })}
      </View>
      {/* Page Health — a private slide-out side meter (right edge, at the shop slot).
          Collapsed via the root's passive onTouchStart, so a scroll/swipe dismisses it
          AND still registers as a scroll/swipe. */}
      <PageHealthMeter ref={pageHealthRef} userId={profile?.id} badgeTier={(profile as any)?.badge_tier} />
    </View>
  );
}

const makeStyles = (colors: ThemePalette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  // Holds the stacked sub-tab pages (each absoluteFill); overflow clips a page's
  // own vertical scroll at the body edges.
  body: { flex: 1, overflow: 'hidden' },
  // The pinned profile card + tab strip — one absolute layer above the grids,
  // translated up as the active grid scrolls (useScrollAwayHeader).
  headerOverlay: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 2, backgroundColor: colors.background },
  // The strip fills the body; each grid is placed at its own column (left = index
  // × viewport, width = viewport) and stays mounted at full size, so none repaints
  // on reveal. top/bottom:0 give each grid the body's full height.
  strip: { flex: 1 },
  page: { position: 'absolute', top: 0, bottom: 0 },
  profileCard: { backgroundColor: colors.background },
  loadingContainer: { flex: 1, backgroundColor: colors.background, alignItems: 'center', justifyContent: 'center' },

  headerBar: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingHorizontal: SPACING.md, paddingTop: SPACING.xxl + SPACING.sm, paddingBottom: SPACING.sm,
  },
  // flexShrink lets a long @name ellipsize instead of shoving the icon row; the
  // actions never compress (flexShrink: 0) now that there are four of them.
  usernameHeader: { color: colors.text, fontSize: 24, fontWeight: '900', flexShrink: 1, marginRight: SPACING.sm },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, flexShrink: 0 },
  settingsBtn: { padding: 4 },
  viewAvatar: { width: 26, height: 26, borderRadius: 13, backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border },
  viewBadge: {
    position: 'absolute', top: -3, right: -5, minWidth: 16, height: 16, borderRadius: 8,
    paddingHorizontal: 3, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1.5, borderColor: colors.background,
  },
  viewBadgeText: { color: '#fff', fontSize: 10, fontWeight: '800' },

  banner: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: SPACING.md, paddingTop: SPACING.md, paddingBottom: SPACING.lg, gap: SPACING.lg,
    borderBottomLeftRadius: RADIUS.xl, borderBottomRightRadius: RADIUS.xl,
  },
  avatarWrap: { alignItems: 'center', justifyContent: 'center' },
  avatarRing: { width: 88, height: 88, borderRadius: RADIUS.full, padding: 3, alignItems: 'center', justifyContent: 'center' },
  avatarImage: { width: 82, height: 82, borderRadius: RADIUS.full },
  avatarPlaceholder: { width: 82, height: 82, borderRadius: RADIUS.full, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.text, fontSize: 32, fontWeight: '700' },

  statsRow: {
    flex: 1, flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.28)', borderRadius: RADIUS.lg,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', paddingVertical: SPACING.sm,
  },
  statItem: { flex: 1, alignItems: 'center', gap: 3 },
  statNumber: { color: '#FFFFFF', fontSize: 21, fontWeight: '800', letterSpacing: -0.3 },
  statLabel: { color: 'rgba(245,245,245,0.7)', fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6 },

  infoSection: { paddingHorizontal: SPACING.md, paddingTop: SPACING.md },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  infoLeft: { flex: 1, gap: 4 },
  // Shop (green) stacked above Spotlight (orange) — both solid with white text.
  sideBtns: { gap: SPACING.sm, alignItems: 'stretch' },
  // No gap: the label is the only child in flow now (the alert dot is
  // absolutely positioned), so there is nothing left to space.
  shopBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.success,
    borderRadius: RADIUS.full,
    paddingVertical: SPACING.sm, paddingHorizontal: SPACING.md,
  },
  shopBtnText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  // Red alert circle (top-left of the Shop button) for unaddressed/unseen shop
  // activity — same recipe as the home header's notification badge, with a
  // background ring so it pops off the green pill.
  shopAlertDot: {
    position: 'absolute', top: -5, left: -5,
    minWidth: 17, height: 17, borderRadius: 8.5,
    backgroundColor: colors.error, paddingHorizontal: 3,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 1.5, borderColor: colors.background,
  },
  shopAlertText: { color: '#fff', fontSize: 9, fontWeight: '800' },
  // Visitor-style cover rail (a preview on your own profile; same look as the
  // public-profile shop rail in app/profile/[id].tsx).
  shopCard: { marginHorizontal: SPACING.md, marginTop: SPACING.md, backgroundColor: colors.surfaceLight, borderRadius: RADIUS.md, padding: SPACING.sm + 2, gap: SPACING.sm },
  shopCardHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  shopCardTitle: { color: colors.text, fontSize: 14, fontWeight: '700' },
  shopCardChevron: { marginLeft: 'auto' },
  shopCardRow: { flexDirection: 'row', gap: SPACING.sm },
  shopThumbWrap: { flex: 1, aspectRatio: 1, borderRadius: RADIUS.sm, overflow: 'hidden', backgroundColor: colors.background },
  shopThumb: { width: '100%', height: '100%' },
  shopThumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  displayName: { color: colors.text, fontSize: 17, fontWeight: '800', letterSpacing: -0.2 },
  titleText: { color: colors.text, fontSize: 13.5, fontWeight: '700' },
  badgeOutline: {
    width: 19, height: 19, borderRadius: RADIUS.full,
    borderWidth: 1, borderColor: colors.border, borderStyle: 'dashed',
    alignItems: 'center', justifyContent: 'center',
  },
  bio: { color: colors.textSecondary, fontSize: 14, lineHeight: 20 },
  bioEmpty: { color: colors.textTertiary, fontSize: 14, fontStyle: 'italic' },
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  // Palette, not literal #fff — white would disappear on the light theme's
  // off-white paper. Mirrors app/profile/[id].tsx.
  linkText: { color: colors.text, fontSize: 13, fontWeight: '600' },

  actionButtons: { flexDirection: 'row', paddingHorizontal: SPACING.md, paddingTop: SPACING.md, gap: SPACING.sm },
  editButton: {
    flex: 1, backgroundColor: colors.surfaceElevated,
    borderWidth: 1, borderColor: colors.border,
    borderRadius: RADIUS.full, paddingVertical: SPACING.sm + 2, alignItems: 'center',
  },
  editButtonText: { color: colors.text, fontSize: 14, fontWeight: '700', letterSpacing: 0.2 },
  secondaryButton: {
    backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border,
    borderRadius: RADIUS.full, paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm + 2, alignItems: 'center', justifyContent: 'center',
  },

  tabsScroll: { marginTop: SPACING.md, borderBottomWidth: 0.5, borderBottomColor: colors.border, flexGrow: 0 },
  tabsRow: { flexDirection: 'row', paddingHorizontal: SPACING.sm, paddingVertical: SPACING.sm, gap: 4 },
  // While the pills fit, the row SPANS the width and they share it — rather than
  // bunching left (dead space beside them) or centred (dead space either side).
  // Both of those read as a strip with something missing from it.
  tabsContentFit: { flexGrow: 1 },
  tabsRowFit: { flexGrow: 1 },
  // flexGrow with flexShrink 0 and a natural basis, deliberately, not flexBasis 0.
  //
  // Equal widths would be prettier by a hair and would truncate "Playlists" the
  // moment a fourth pill appears — and worse, it would break the fit measurement
  // this depends on: pills that can shrink always report content exactly the
  // width of the viewport, so the row would never admit to overflowing and would
  // squeeze five tabs into a phone instead of letting them scroll. Growing from
  // a natural basis fills the row, keeps every label whole, and still overflows
  // honestly when there are too many.
  tabFit: { flexGrow: 1, flexShrink: 0, justifyContent: 'center' },
  tab: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingVertical: SPACING.sm, paddingHorizontal: SPACING.md,
    borderRadius: RADIUS.full, borderWidth: 1, borderColor: 'transparent',
  },
  activeTab: { backgroundColor: colors.primary + '18', borderColor: colors.primary + '3A' },
  tabText: { color: colors.textTertiary, fontSize: 12, fontWeight: '600' },
  activeTabText: { color: colors.primary, fontWeight: '700' },
  tabUnderline: { position: 'absolute', left: 0, bottom: 0, height: 2.5, borderRadius: 1.5 },

  pager: { flex: 1 },
  // Off-tab pages stay MOUNTED and LAID OUT (not display:none) — stacked behind
  // the active page, invisible and non-interactive, at the SAME full size. Keeping
  // the size constant is what stops the FlashList inside from dropping and
  // re-rendering its cells on reveal: display:none gave a hidden page zero size,
  // so revealing it re-laid-out the grid from scratch — the blank→refresh flash
  // when switching sub-tabs. (The slide still works: it animates this container's
  // translateX, independent of how off-tab pages are hidden.)
  pageHidden: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    opacity: 0, zIndex: -1,
  },
  pageContent: { paddingBottom: SPACING.xxl + 80 },

  // ── Album shelf ─────────────────────────────────────────────────────────────
  // Identical to the visited profile's, on purpose — see renderAlbumShelf.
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
  // Label and its owner-only action on one line, so the action reads as part of
  // the section rather than a control floating above the tab.
  shelfHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  shelfAction: { color: colors.primaryLight, fontSize: 13, fontWeight: '700', marginBottom: SPACING.xs },
  albumCard: { width: 124 },
  albumCardCover: { width: 124, height: 124, borderRadius: RADIUS.md, backgroundColor: colors.surfaceLight },
  albumCardCoverEmpty: { alignItems: 'center', justifyContent: 'center' },
  albumCardTitle: { color: colors.text, fontSize: 13.5, fontWeight: '700', marginTop: 7 },
  albumCardMeta: { color: quietText(colors), fontSize: 12, marginTop: 1 },

  musicList: { paddingHorizontal: SPACING.md, paddingTop: SPACING.sm, gap: SPACING.sm },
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
